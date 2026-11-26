package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

// stallingUpstream answers only once the gate hangs up, so the gate's own timeout
// or the caller leaving is what ends the request.
func stallingUpstream(t *testing.T) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-r.Context().Done():
		case <-time.After(5 * time.Second):
		}
	}))
}

func TestForwardRequestUpstreamTimeoutIs504(t *testing.T) {
	origTarget, origClient := targetAPI, proxyClient
	defer func() { targetAPI, proxyClient = origTarget, origClient }()

	upstream := stallingUpstream(t)
	defer upstream.Close()
	targetAPI = upstream.URL
	proxyClient = &http.Client{Timeout: 50 * time.Millisecond}

	r := httptest.NewRequest(http.MethodGet, "/api/v1/subnets/ohlc?netuid=1", nil)
	w := httptest.NewRecorder()
	status := forwardRequest(w, r, "", "rid", nil)

	if status != http.StatusGatewayTimeout || w.Code != http.StatusGatewayTimeout {
		t.Errorf("status: returned %d, wrote %d, want 504", status, w.Code)
	}
}

func TestForwardRequestUnreachableUpstreamIs502(t *testing.T) {
	origTarget := targetAPI
	defer func() { targetAPI = origTarget }()

	upstream := httptest.NewServer(http.NotFoundHandler())
	targetAPI = upstream.URL
	upstream.Close()

	r := httptest.NewRequest(http.MethodGet, "/api/v1/subnets/ohlc?netuid=1", nil)
	w := httptest.NewRecorder()
	status := forwardRequest(w, r, "", "rid", nil)

	if status != http.StatusBadGateway || w.Code != http.StatusBadGateway {
		t.Errorf("status: returned %d, wrote %d, want 502", status, w.Code)
	}
}

func TestForwardRequestCallerLeavingIsNotAnUpstreamError(t *testing.T) {
	origTarget := targetAPI
	defer func() { targetAPI = origTarget }()

	upstream := stallingUpstream(t)
	defer upstream.Close()
	targetAPI = upstream.URL

	ctx, cancel := context.WithCancel(context.Background())
	time.AfterFunc(50*time.Millisecond, cancel)
	r := httptest.NewRequest(http.MethodGet, "/api/v1/subnets/ohlc?netuid=1", nil).WithContext(ctx)
	w := httptest.NewRecorder()

	started := time.Now()
	status := forwardRequest(w, r, "", "rid", nil)

	if status != statusClientClosedRequest {
		t.Errorf("status: got %d, want %d", status, statusClientClosedRequest)
	}
	if w.Body.Len() != 0 {
		t.Errorf("wrote a body for a caller that left: %q", w.Body.String())
	}
	if time.Since(started) > 2*time.Second {
		t.Errorf("the upstream request was held for %s after the caller left", time.Since(started))
	}
}

func TestForwardRequestPreservesForwardedForPeer(t *testing.T) {
	origTarget := targetAPI
	defer func() { targetAPI = origTarget }()

	var got http.Header
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = r.Header.Clone()
		w.WriteHeader(http.StatusOK)
	}))
	defer upstream.Close()
	targetAPI = upstream.URL

	r := httptest.NewRequest(http.MethodGet, "/api/v1/subnets/ohlc?netuid=1", nil)
	r.RemoteAddr = "10.0.0.7:5555"
	r.Header.Set("X-Forwarded-For", "1.2.3.4")
	w := httptest.NewRecorder()
	forwardRequest(w, r, "", "rid", nil)

	if got.Get("X-Forwarded-For") != "1.2.3.4, 10.0.0.7" {
		t.Errorf("X-Forwarded-For: got %q", got.Get("X-Forwarded-For"))
	}
}

func TestOutcomeForStatus(t *testing.T) {
	cases := map[int]string{
		http.StatusOK:                  "ok",
		http.StatusNotFound:            "ok",
		http.StatusTooManyRequests:     "ok",
		statusClientClosedRequest:      "client_closed",
		http.StatusInternalServerError: "upstream_error",
		http.StatusBadGateway:          "upstream_error",
		http.StatusGatewayTimeout:      "upstream_error",
	}
	for status, want := range cases {
		if got := outcomeForStatus(status); got != want {
			t.Errorf("outcomeForStatus(%d) = %q, want %q", status, got, want)
		}
	}
}
