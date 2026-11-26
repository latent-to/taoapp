package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/redis/go-redis/v9"
)

func TestX402UnverifiedAttemptsLeaveNoReplayEntries(t *testing.T) {
	fac := &testFacilitator{invalid: true}
	g, _ := paymentFixture(t, fac, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { t.Error("unverified upstream request") }))
	path := "/api/beta/analytics/subnets/holders?netuid=64"
	signature := testPayment(t, g, path)
	for i := 0; i < 10; i++ {
		proof := base64.StdEncoding.EncodeToString([]byte(fmt.Sprintf(`{"anything":%d}`, i)))
		for _, s := range []string{signature, proof} {
			if w := paidCall(g, path, s); w.Code != 402 && w.Code != 400 {
				t.Fatalf("status=%d", w.Code)
			}
		}
	}
	keys, err := g.store.Keys(context.Background(), "x402:attempt:*").Result()
	if err != nil || len(keys) != 0 {
		t.Fatalf("unverified entries: %v %v", keys, err)
	}
}

func TestX402UpstreamFailureCanRecoverWithSameProof(t *testing.T) {
	fac := &testFacilitator{}
	fail := true
	g, hits := paymentFixture(t, fac, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if fail {
			w.WriteHeader(503)
		}
		w.Write([]byte(`[]`))
	}))
	path := "/api/beta/analytics/subnets/holders?netuid=64"
	proof := testPayment(t, g, path)
	if w := paidCall(g, path, proof); w.Code != 503 {
		t.Fatalf("first status=%d", w.Code)
	}
	keys, _ := g.store.Keys(context.Background(), "x402:attempt:*").Result()
	if len(keys) != 0 || fac.settles.Load() != 0 {
		t.Fatal("unsettled failure reserved authorization")
	}
	fail = false
	if w := paidCall(g, path, proof); w.Code != 200 {
		t.Fatalf("retry=%d %s", w.Code, w.Body)
	}
	keys, _ = g.store.Keys(context.Background(), "x402:attempt:*").Result()
	if hits.Load() != 2 || fac.settles.Load() != 1 || len(keys) != 1 {
		t.Fatal("retry did not settle exactly once")
	}
	ttl, _ := g.store.TTL(context.Background(), keys[0]).Result()
	if ttl <= 0 || ttl > 10*time.Minute {
		t.Fatalf("unexpected retry TTL %v", ttl)
	}
}

func TestX402SettlementSurvivesDisconnect(t *testing.T) {
	fac := &testFacilitator{entered: make(chan struct{}), release: make(chan struct{}), settleContext: make(chan context.Context, 1)}
	g, _ := paymentFixture(t, fac, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte(`[]`)) }))
	path := "/api/beta/analytics/subnets/holders?netuid=64"
	proof := testPayment(t, g, path)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	req := httptest.NewRequest("GET", path, nil).WithContext(ctx)
	req.Header.Set("PAYMENT-SIGNATURE", proof)
	w := httptest.NewRecorder()
	done := make(chan struct{})
	go func() { g.ServeHTTP(w, req); close(done) }()
	<-fac.entered
	settleCtx := <-fac.settleContext
	cancel()
	deadline, ok := settleCtx.Deadline()
	if settleCtx.Err() != nil || !ok || time.Until(deadline) > x402SettlementTimeout || time.Until(deadline) < 25*time.Second {
		t.Error("settlement context cancelled with request or lacks independent bounded deadline")
	}
	close(fac.release)
	<-done
	retry := paidCall(g, path, proof)
	if w.Code != 200 || retry.Code != 200 || retry.Header().Get("PAYMENT-RESPONSE") != w.Header().Get("PAYMENT-RESPONSE") || fac.settles.Load() != 1 {
		t.Fatalf("disconnected payment was not saved/replayed: first=%d retry=%d settles=%d", w.Code, retry.Code, fac.settles.Load())
	}
}

// Fails the completed-receipt write, leaving the pending reservation in place.
type failPaymentWrite struct{}

func (h failPaymentWrite) DialHook(next redis.DialHook) redis.DialHook { return next }
func (h failPaymentWrite) ProcessPipelineHook(next redis.ProcessPipelineHook) redis.ProcessPipelineHook {
	return next
}
func (h failPaymentWrite) ProcessHook(next redis.ProcessHook) redis.ProcessHook {
	return func(ctx context.Context, cmd redis.Cmder) error {
		args := cmd.Args()
		if cmd.Name() == "set" && len(args) > 2 && strings.HasPrefix(fmt.Sprint(args[1]), "x402:attempt:") {
			body := fmt.Sprint(args[2])
			if b, ok := args[2].([]byte); ok {
				body = string(b)
			}
			var state paidResponse
			json.Unmarshal([]byte(body), &state)
			if state.Status != 0 {
				return fmt.Errorf("OOM command not allowed")
			}
		}
		return next(ctx, cmd)
	}
}

func TestX402ReplayRecordsHoldNoBodies(t *testing.T) {
	fac := &testFacilitator{}
	body := `[{"coldkey":"` + strings.Repeat("x", 1<<20) + `"}]`
	g, hits := paymentFixture(t, fac, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte(body)) }))
	path := "/api/beta/analytics/subnets/holders?netuid=64"
	proof := testPayment(t, g, path)
	first := paidCall(g, path, proof)
	keys, _ := g.store.Keys(context.Background(), "x402:attempt:*").Result()
	if first.Code != 200 || first.Body.String() != body || len(keys) != 1 {
		t.Fatalf("payment: %d keys=%d", first.Code, len(keys))
	}
	stored, _ := g.store.Get(context.Background(), keys[0]).Result()
	if len(stored) > 4096 || strings.Contains(stored, "xxxxxxxx") {
		t.Fatalf("replay record holds the body: %d bytes", len(stored))
	}
	var record paidResponse
	json.Unmarshal([]byte(stored), &record)
	if record.Status != 200 || record.BodyHash != bodyDigest([]byte(body)) || record.Header.Get("PAYMENT-RESPONSE") == "" {
		t.Fatalf("incomplete receipt: %s", stored)
	}
	replay := paidCall(g, path, proof)
	if replay.Code != 200 || replay.Body.String() != body || replay.Header().Get("PAYMENT-RESPONSE") != first.Header().Get("PAYMENT-RESPONSE") || hits.Load() != 2 || fac.settles.Load() != 1 {
		t.Fatalf("replay: %d hits=%d settles=%d", replay.Code, hits.Load(), fac.settles.Load())
	}
}

func TestX402ReplayRefetchFailureDoesNotResettle(t *testing.T) {
	fac := &testFacilitator{}
	fail := false
	g, hits := paymentFixture(t, fac, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if fail {
			w.WriteHeader(503)
		}
		w.Write([]byte(`[]`))
	}))
	path := "/api/beta/analytics/subnets/holders?netuid=64"
	proof := testPayment(t, g, path)
	if w := paidCall(g, path, proof); w.Code != 200 {
		t.Fatalf("payment: %d %s", w.Code, w.Body)
	}
	fail = true
	logs := captureLogs(t)
	w := paidCall(g, path, proof)
	if w.Code != 502 || !strings.Contains(w.Body.String(), "without re-signing") || strings.Contains(w.Body.String(), "no payment settled") || w.Header().Get("PAYMENT-RESPONSE") == "" {
		t.Fatalf("misleading replay failure: %d %s", w.Code, w.Body)
	}
	if !strings.Contains(logs.String(), "settled replay fetch failed") {
		t.Fatalf("replay failure not logged: %s", logs)
	}
	fail = false
	if w := paidCall(g, path, proof); w.Code != 200 || fac.settles.Load() != 1 || hits.Load() != 3 {
		t.Fatalf("receipt lost or re-settled: %d settles=%d hits=%d", w.Code, fac.settles.Load(), hits.Load())
	}
}

func TestX402PersistenceFailureDeliversPaidData(t *testing.T) {
	fac := &testFacilitator{}
	g, _ := paymentFixture(t, fac, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte(`[]`)) }))
	g.store.AddHook(failPaymentWrite{})
	logs := captureLogs(t)
	path := "/api/beta/analytics/subnets/holders?netuid=64"
	proof := testPayment(t, g, path)
	req := httptest.NewRequest("GET", path, nil)
	req.Header.Set("PAYMENT-SIGNATURE", proof)
	req.Header.Set("X-Request-ID", "original-payment-123")
	w := httptest.NewRecorder()
	g.ServeHTTP(w, req)
	retry := paidCall(g, path, proof)
	for _, r := range []*httptest.ResponseRecorder{retry} {
		if !strings.Contains(r.Body.String(), "original-payment-123") || !strings.Contains(r.Body.String(), "Do not re-sign") || strings.Contains(r.Body.String(), "Retry the same") {
			t.Fatalf("misleading response: %s", r.Body)
		}
	}
	if w.Code != 200 || w.Body.String() != "[]" || w.Header().Get("PAYMENT-RESPONSE") == "" || retry.Code != 409 || fac.settles.Load() != 1 {
		t.Fatal("paid response withheld or payment re-settled")
	}
	for _, value := range []string{"original-payment-123", "0x123", "OOM command not allowed", "replay unavailable"} {
		if !strings.Contains(logs.String(), value) {
			t.Fatalf("missing reconciliation metadata %q: %s", value, logs)
		}
	}
}

func TestX402RootTrailingSlashAndTimeBounds(t *testing.T) {
	g, _ := paymentFixture(t, &testFacilitator{}, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte(`[]`)) }))
	for _, path := range []string{"/api/beta/analytics/subnets/holders/?netuid=0", "/api/beta/analytics/subnets/metagraph/0/"} {
		proof := testPayment(t, g, path)
		if w := paidCall(g, path, proof); w.Code != 200 {
			t.Fatalf("root/slash: %d %s", w.Code, w.Body)
		}
	}
	now := time.Date(2026, 10, 5, 12, 0, 42, 123, time.UTC)
	r := httptest.NewRequest("GET", "/api/beta/analytics/subnets/transactions?netuid=64", nil)
	if err := validatePaidQuery(r, x402Route(r.URL.Path), now); err != nil {
		t.Fatal(err)
	}
	if r.URL.Query().Get("end") != "2026-10-05T12:00:00Z" {
		t.Fatalf("unstable default: %s", r.URL)
	}
	unix, err := parsePaidTime(fmt.Sprint(now.Unix()))
	if err != nil || !unix.Equal(now.Truncate(time.Second)) {
		t.Fatalf("Unix timestamp: %v %v", unix, err)
	}
}

func TestX402QuoteLogOutcome(t *testing.T) {
	g, _ := paymentFixture(t, &testFacilitator{}, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	logs := captureLogs(t)
	paidCall(g, "/api/beta/analytics/subnets/holders?netuid=64", "")
	if !strings.Contains(logs.String(), `"outcome":"payment_required"`) {
		t.Fatalf("quote logged as error: %s", logs)
	}
}

func TestX402BooleanConfig(t *testing.T) {
	t.Setenv("X402_ENABLED", "TRUE")
	t.Setenv("X402_ALLOW_MAINNET", "TRUE")
	t.Setenv("X402_NETWORK", "eip155:8453")
	t.Setenv("X402_PAY_TO", "0x1111111111111111111111111111111111111111")
	t.Setenv("CDP_API_KEY_ID", "test")
	t.Setenv("CDP_API_KEY_SECRET", "test")
	if _, err := loadX402Config(); err != nil {
		t.Fatal(err)
	}
	t.Setenv("X402_ALLOW_MAINNET", "maybe")
	if _, err := loadX402Config(); err == nil {
		t.Fatal("invalid boolean accepted")
	}
}
