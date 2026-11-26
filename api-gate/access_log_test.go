package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	log "github.com/sirupsen/logrus"
)

func TestMain(m *testing.M) {
	clientIPSource = clientIPSourcePeer
	os.Exit(m.Run())
}

func captureLogs(t *testing.T) *bytes.Buffer {
	t.Helper()
	buf := &bytes.Buffer{}
	origOut, origFmt := log.StandardLogger().Out, log.StandardLogger().Formatter
	log.SetOutput(buf)
	log.SetFormatter(&log.JSONFormatter{})
	t.Cleanup(func() {
		log.SetOutput(origOut)
		log.SetFormatter(origFmt)
	})
	return buf
}

func TestResolveRequestIDHonorsValidHeader(t *testing.T) {
	r := httptest.NewRequest(http.MethodGet, "/api/v1/subnets/ohlc", nil)
	r.Header.Set("X-Request-ID", "abc-123")
	if got := resolveRequestID(r); got != "abc-123" {
		t.Errorf("got %q", got)
	}
}

func TestResolveRequestIDRejectsGarbage(t *testing.T) {
	r := httptest.NewRequest(http.MethodGet, "/", nil)
	r.Header.Set("X-Request-ID", strings.Repeat("x", 200))
	got := resolveRequestID(r)
	if got == strings.Repeat("x", 200) || got == "" {
		t.Errorf("expected generated id, got %q", got)
	}
	if !strings.HasPrefix(got, "gate-") {
		t.Errorf("generated id should be prefixed gate-, got %q", got)
	}
}

func TestResolveRequestIDGeneratesPrefixedIDWhenMissing(t *testing.T) {
	r := httptest.NewRequest(http.MethodGet, "/", nil)
	got := resolveRequestID(r)
	if !strings.HasPrefix(got, "gate-") {
		t.Errorf("generated id should be prefixed gate-, got %q", got)
	}
}

func TestEmitAccessOmitsKeyIDWhenUnauthed(t *testing.T) {
	buf := captureLogs(t)
	r := httptest.NewRequest(http.MethodGet, "/api/v1/secret?foo=1", nil)
	r.Header.Set("User-Agent", "test-agent")
	r.RemoteAddr = "10.0.0.7:1"
	emitAccess(r, &accessRecord{
		RequestID: "rid-1",
		Auth:      "none",
		Status:    401,
		Outcome:   "missing_key",
	})
	var line map[string]any
	if err := json.Unmarshal(buf.Bytes(), &line); err != nil {
		t.Fatal(err)
	}
	if line["event"] != "access" || line["outcome"] != "missing_key" {
		t.Fatalf("unexpected log: %s", buf.String())
	}
	if _, ok := line["key_id"]; ok {
		t.Fatal("key_id must be omitted")
	}
	if line["path"] != "/api/v1/secret" {
		t.Errorf("path: %v", line["path"])
	}
	if strings.Contains(buf.String(), "foo=1") {
		t.Fatal("must not log query string")
	}
	if _, ok := line["user_agent"]; ok {
		t.Fatal("user_agent must be omitted")
	}
}

func TestEmitAdminNeverIncludesRawKey(t *testing.T) {
	buf := captureLogs(t)
	r := httptest.NewRequest(http.MethodPost, "/keys", nil)
	r.RemoteAddr = "10.0.0.7:1"
	key := APIKey{Key: "deadbeef", KeyID: "key_abc", Tier: "free"}
	emitAdmin(r, adminRecord{Action: "create", KeyID: key.KeyID, Tier: key.Tier})
	if strings.Contains(buf.String(), key.Key) {
		t.Fatal("must not log a raw key")
	}
	var line map[string]any
	if err := json.Unmarshal(buf.Bytes(), &line); err != nil {
		t.Fatal(err)
	}
	if line["event"] != "admin" || line["action"] != "create" || line["key_id"] != key.KeyID {
		t.Fatalf("unexpected log: %s", buf.String())
	}
	if _, ok := line["user_agent"]; ok {
		t.Fatal("user_agent must be omitted")
	}
}

func TestClientIPPeerIgnoresCloudflareHeaders(t *testing.T) {
	r := httptest.NewRequest(http.MethodGet, "/", nil)
	r.RemoteAddr = "10.0.0.7:5555"
	r.Header.Set("CF-Connecting-IP", "1.2.3.4")
	r.Header.Set("X-Real-IP", "5.6.7.8")
	if got := clientIP(r); got != "10.0.0.7" {
		t.Errorf("peer mode: got %q", got)
	}
}

func TestClientIPCloudflarePrefersConnectingIP(t *testing.T) {
	orig := clientIPSource
	clientIPSource = clientIPSourceCloudflare
	t.Cleanup(func() { clientIPSource = orig })

	r := httptest.NewRequest(http.MethodGet, "/", nil)
	r.RemoteAddr = "10.0.0.7:5555"
	r.Header.Set("CF-Connecting-IP", "1.2.3.4")
	r.Header.Set("X-Real-IP", "5.6.7.8")
	if got := clientIP(r); got != "1.2.3.4" {
		t.Errorf("got %q, want CF-Connecting-IP", got)
	}
}

func TestApplyClientIPSourceRejectsGarbage(t *testing.T) {
	orig := clientIPSource
	t.Cleanup(func() { clientIPSource = orig })
	if err := applyClientIPSource("xff"); err == nil {
		t.Fatal("expected error")
	}
}

func TestProxyHandlerKeylessNonPublicLogsMissingKey(t *testing.T) {
	buf := captureLogs(t)
	orig := appConfig
	defer func() { appConfig = orig }()
	appConfig = Config{}

	r := httptest.NewRequest(http.MethodGet, "/api/v1/portfolio/allocation", nil)
	r.RemoteAddr = "10.0.0.7:1"
	w := httptest.NewRecorder()
	proxyHandler(w, r)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("status %d", w.Code)
	}
	if !strings.Contains(buf.String(), `"outcome":"missing_key"`) {
		t.Fatalf("log: %s", buf.String())
	}
	if strings.Contains(buf.String(), `"key_id"`) {
		t.Fatal("key_id must be omitted")
	}
}

func TestProxyHandlerRedisErrorLogsKeyLookupError(t *testing.T) {
	buf := captureLogs(t)
	origLookup, origConfig := lookupAPIKey, appConfig
	t.Cleanup(func() {
		lookupAPIKey = origLookup
		appConfig = origConfig
	})
	appConfig = Config{}
	lookupAPIKey = func(context.Context, string) (APIKey, bool, error) {
		return APIKey{}, false, fmt.Errorf("redis down")
	}

	r := httptest.NewRequest(http.MethodGet, "/api/v1/portfolio/allocation", nil)
	r.Header.Set("X-API-Key", "sk_test_lookup")
	r.RemoteAddr = "10.0.0.7:1"
	w := httptest.NewRecorder()
	proxyHandler(w, r)
	if w.Code != http.StatusForbidden {
		t.Fatalf("status %d", w.Code)
	}
	if !strings.Contains(buf.String(), `"outcome":"key_lookup_error"`) {
		t.Fatalf("log: %s", buf.String())
	}
}

func TestProxyHandlerBadKeyLogsInvalidKey(t *testing.T) {
	buf := captureLogs(t)
	origLookup, origConfig := lookupAPIKey, appConfig
	t.Cleanup(func() {
		lookupAPIKey = origLookup
		appConfig = origConfig
	})
	appConfig = Config{}
	lookupAPIKey = func(context.Context, string) (APIKey, bool, error) {
		return APIKey{}, false, nil
	}

	r := httptest.NewRequest(http.MethodGet, "/api/v1/portfolio/allocation", nil)
	r.Header.Set("X-API-Key", "sk_test_bad")
	r.RemoteAddr = "10.0.0.7:1"
	w := httptest.NewRecorder()
	proxyHandler(w, r)
	if w.Code != http.StatusForbidden {
		t.Fatalf("status %d", w.Code)
	}
	if !strings.Contains(buf.String(), `"outcome":"invalid_key"`) {
		t.Fatalf("log: %s", buf.String())
	}
}

func TestForwardRequestSetsRealIPFromCloudflareHeader(t *testing.T) {
	origSource, origTarget := clientIPSource, targetAPI
	defer func() {
		clientIPSource = origSource
		targetAPI = origTarget
	}()
	clientIPSource = clientIPSourceCloudflare

	var got http.Header
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = r.Header.Clone()
		w.WriteHeader(http.StatusOK)
	}))
	defer upstream.Close()
	targetAPI = upstream.URL

	r := httptest.NewRequest(http.MethodGet, "/api/v1/subnets/ohlc?netuid=1", nil)
	r.RemoteAddr = "10.0.0.7:5555"
	r.Header.Set("CF-Connecting-IP", "1.2.3.4")
	r.Header.Set("X-Forwarded-For", "9.9.9.9")
	r.Header.Set("X-Real-IP", "6.6.6.6")
	r.Header.Set("X-Key-ID", "spoofed")
	r.Header.Set("X-Request-ID", "client-spoof")
	w := httptest.NewRecorder()

	status := forwardRequest(w, r, "", "gate-rid", nil)

	if status != http.StatusOK {
		t.Fatalf("upstream status: got %d", status)
	}
	if got.Get("X-Real-IP") != "1.2.3.4" {
		t.Errorf("X-Real-IP: got %q, want CF-Connecting-IP 1.2.3.4", got.Get("X-Real-IP"))
	}
	if got.Get("X-Request-ID") != "gate-rid" {
		t.Errorf("X-Request-ID: got %q, want gate-rid", got.Get("X-Request-ID"))
	}
	if _, present := got["X-Key-Id"]; present {
		t.Error("anonymous requests must not carry X-Key-ID")
	}
}

func TestForwardRequestPeerIgnoresSpoofedRealIP(t *testing.T) {
	origTarget := targetAPI
	defer func() { targetAPI = origTarget }()

	var got http.Header
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = r.Header.Clone()
		w.WriteHeader(http.StatusOK)
	}))
	defer upstream.Close()
	targetAPI = upstream.URL

	r := httptest.NewRequest(http.MethodGet, "/api/v1/subnets/ohlc", nil)
	r.RemoteAddr = "10.0.0.7:5555"
	r.Header.Set("X-Real-IP", "6.6.6.6")
	w := httptest.NewRecorder()
	forwardRequest(w, r, "", "rid", nil)
	if got.Get("X-Real-IP") != "10.0.0.7" {
		t.Errorf("X-Real-IP: got %q, want peer", got.Get("X-Real-IP"))
	}
}

func TestClientIPIgnoresForwardedForInPeerMode(t *testing.T) {
	r := httptest.NewRequest(http.MethodGet, "/api/v1/subnets/ohlc", nil)
	r.RemoteAddr = "10.0.0.7:5555"
	r.Header.Set("X-Forwarded-For", "1.2.3.4, 5.6.7.8")

	if got := clientIP(r); got != "10.0.0.7" {
		t.Errorf("got %q, want the connection peer 10.0.0.7", got)
	}
}

func TestProxyHandlerKeylessRequestsOutsideAllowlistNeedAKey(t *testing.T) {
	orig := appConfig
	defer func() { appConfig = orig }()
	appConfig = Config{}

	cases := []struct {
		method, path string
	}{
		{http.MethodGet, "/api/beta/subnets/ohlc"},
		{http.MethodGet, "/api/v1/portfolio/allocation"},
		{http.MethodPost, "/api/v1/subnets/ohlc"},
		{http.MethodDelete, "/api/v1/portfolio/history"},
	}
	for _, c := range cases {
		r := httptest.NewRequest(c.method, c.path, nil)
		w := httptest.NewRecorder()
		proxyHandler(w, r)
		if w.Code != http.StatusUnauthorized {
			t.Errorf("%s %s: got %d, want 401", c.method, c.path, w.Code)
		}
	}
}
