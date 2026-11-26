package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/alicebob/miniredis/v2"
	"github.com/redis/go-redis/v9"
)

// limiterFixture points the gateway at a miniredis and a stub upstream, and
// restores every global it touches.
func limiterFixture(t *testing.T, rateLimit int) (*miniredis.Miniredis, *int) {
	t.Helper()
	origClient, origConfig, origLookup, origTarget := client, appConfig, lookupAPIKey, targetAPI
	t.Cleanup(func() {
		client, appConfig, lookupAPIKey, targetAPI = origClient, origConfig, origLookup, origTarget
	})

	db := miniredis.RunT(t)
	client = redis.NewClient(&redis.Options{Addr: db.Addr()})
	t.Cleanup(func() { client.Close() })

	hits := 0
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits++
		w.Write([]byte(`[]`))
	}))
	t.Cleanup(upstream.Close)
	targetAPI = upstream.URL

	appConfig = Config{PublicPaths: []string{"/public"}, PublicRateLimit: 1}
	lookupAPIKey = func(context.Context, string) (APIKey, bool, error) {
		return APIKey{KeyID: "key_test", Tier: "standard", RateLimit: rateLimit}, true, nil
	}
	return db, &hits
}

func limiterCall(keyed bool) *httptest.ResponseRecorder {
	path := "/public"
	if keyed {
		path = "/api/beta/current"
	}
	r := httptest.NewRequest(http.MethodGet, path, nil)
	r.RemoteAddr = "10.0.0.7:1"
	if keyed {
		r.Header.Set("X-API-Key", "test-key")
	}
	w := httptest.NewRecorder()
	proxyHandler(w, r)
	return w
}

func TestRateLimitExceededIs429WithRetryAfter(t *testing.T) {
	for _, keyed := range []bool{true, false} {
		_, hits := limiterFixture(t, 1)
		if w := limiterCall(keyed); w.Code != http.StatusOK {
			t.Fatalf("keyed=%v first call: %d %s", keyed, w.Code, w.Body)
		}
		w := limiterCall(keyed)
		if w.Code != http.StatusTooManyRequests || w.Header().Get("Retry-After") == "" {
			t.Fatalf("keyed=%v over limit: %d retry-after=%q", keyed, w.Code, w.Header().Get("Retry-After"))
		}
		if *hits != 1 {
			t.Fatalf("keyed=%v limited request reached upstream (%d hits)", keyed, *hits)
		}
	}
}

// A limiter that cannot answer (for example a Redis failover) must fail
// closed as a server fault, never as a 429 the caller would blame on itself.
func TestRateLimiterFailureIs503NotRateLimited(t *testing.T) {
	for _, keyed := range []bool{true, false} {
		db, hits := limiterFixture(t, 10)
		logs := captureLogs(t)
		db.Close()

		w := limiterCall(keyed)
		if w.Code != http.StatusServiceUnavailable || w.Header().Get("Retry-After") == "" {
			t.Fatalf("keyed=%v limiter down: %d retry-after=%q", keyed, w.Code, w.Header().Get("Retry-After"))
		}
		if !strings.Contains(w.Body.String(), "Rate limiter unavailable") {
			t.Fatalf("keyed=%v body: %q", keyed, w.Body.String())
		}
		if !strings.Contains(logs.String(), `"outcome":"upstream_error"`) || strings.Contains(logs.String(), `"outcome":"rate_limited"`) {
			t.Fatalf("keyed=%v access log: %s", keyed, logs)
		}
		if *hits != 0 {
			t.Fatalf("keyed=%v request reached upstream with the limiter down", keyed)
		}
	}
}

// The monthly quota script writes to Redis too, so it fails the same way
// during a failover. Only that script errors here: the per-minute limiter
// passes, then the quota counter holds a non-numeric value.
func TestMonthlyQuotaFailureIs503(t *testing.T) {
	db, hits := limiterFixture(t, 10)
	logs := captureLogs(t)

	created := time.Now().UTC().Add(-time.Hour)
	lookupAPIKey = func(context.Context, string) (APIKey, bool, error) {
		return APIKey{KeyID: "key_test", Tier: "standard", RateLimit: 10, MonthlyQuota: 100, KeyCreatedAt: created}, true, nil
	}
	cycle := billingCycleStart(created, time.Now().UTC()).Format("2006-01-02")
	db.Set("usage_month:key_test:"+cycle, "not-a-number")

	w := limiterCall(true)
	if w.Code != http.StatusServiceUnavailable || w.Header().Get("Retry-After") == "" {
		t.Fatalf("quota check failing: %d retry-after=%q body=%q", w.Code, w.Header().Get("Retry-After"), w.Body)
	}
	if !strings.Contains(logs.String(), `"outcome":"upstream_error"`) {
		t.Fatalf("access log: %s", logs)
	}
	if *hits != 0 {
		t.Fatal("request reached upstream with the quota check failing")
	}
}
