package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/redis/go-redis/v9"
	x402 "github.com/x402-foundation/x402/go/v2"
	xhttp "github.com/x402-foundation/x402/go/v2/http"
)

func TestX402SettlementRejections(t *testing.T) {
	for _, tc := range []struct {
		reason, tx string
		terminal   bool
	}{
		{"insufficient_funds", "", true},
		{"invalid_signature", "", true},
		{"invalid_exact_evm_payload_signature", "", true},
		{"invalid_exact_evm_payload_authorization_valid_before", "", true},
		{"insufficient_funds", "0xbroadcast", false},
		{"settle_exact_evm_transaction_confirmation_timed_out", "", false},
		{"invalid_exact_evm_failed_to_get_receipt", "", false},
		{"invalid_exact_evm_nonce_already_used", "", false},
		{"unknown_error", "", false},
	} {
		t.Run(tc.reason+tc.tx, func(t *testing.T) {
			fac := &testFacilitator{rejection: &x402.SettleResponse{ErrorReason: tc.reason, Transaction: tc.tx, Network: "eip155:84532"}}
			g, _ := paymentFixture(t, fac, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.Write([]byte(`{"secret":"paid-body"}`)) }))
			logs := captureLogs(t)
			path := "/api/beta/analytics/subnets/holders?netuid=64"
			proof := testPayment(t, g, path)
			w := paidCall(g, path, proof)
			want := 502
			if tc.terminal {
				want = 402
			}
			if w.Code != want || strings.Contains(w.Body.String(), "paid-body") {
				t.Fatalf("rejection: %d %s", w.Code, w.Body)
			}
			receipt, err := base64.StdEncoding.DecodeString(w.Header().Get("PAYMENT-RESPONSE"))
			if err != nil || !strings.Contains(string(receipt), tc.reason) {
				t.Fatalf("lost rejection reason: %s %v", receipt, err)
			}
			if !strings.Contains(logs.String(), tc.reason) || (tc.tx != "" && !strings.Contains(logs.String(), tc.tx)) {
				t.Fatalf("missing settlement metadata: %s", logs)
			}
			if strings.Contains(logs.String(), proof) || strings.Contains(logs.String(), "paid-body") || strings.Contains(logs.String(), "0xtest") {
				t.Fatal("sensitive payment data logged")
			}
			keys, _ := g.store.Keys(context.Background(), "x402:attempt:*").Result()
			if tc.terminal {
				if len(keys) != 0 {
					t.Fatal("terminal rejection retained proof")
				}
				fac.rejection = nil
				if retry := paidCall(g, path, proof); retry.Code != 200 || fac.settles.Load() != 2 {
					t.Fatalf("rejected proof cannot recover: %d", retry.Code)
				}
			} else {
				if len(keys) != 1 {
					t.Fatal("uncertain settlement released proof")
				}
				if retry := paidCall(g, path, proof); retry.Code != 502 || fac.settles.Load() != 1 {
					t.Fatal("uncertain settlement retried")
				}
			}
		})
	}
}

func TestX402TypedRejectionAndPendingObservation(t *testing.T) {
	for _, reason := range []string{"insufficient_funds", "settlement_pending"} {
		fac := observedFacilitator{&testFacilitator{settleError: &x402.SettleError{ErrorReason: reason}}}
		attempt := &paymentAttempt{logger: paymentLogger(context.Background())}
		ctx := context.WithValue(context.Background(), paymentAttemptKey{}, attempt)
		fac.Settle(ctx, nil, nil)
		if attempt.terminalRejection() != (reason == "insufficient_funds") {
			t.Fatal("incorrect typed rejection classification")
		}
		// A subsequent wallet rejection must not override an earlier pending result.
		if reason == "settlement_pending" {
			later := observedFacilitator{&testFacilitator{rejection: &x402.SettleResponse{ErrorReason: "insufficient_funds"}}}
			later.Settle(ctx, nil, nil)
			if attempt.terminalRejection() {
				t.Fatal("pending history lost")
			}
		}
	}
}

type failPaymentCommand string

func (h failPaymentCommand) DialHook(next redis.DialHook) redis.DialHook { return next }
func (h failPaymentCommand) ProcessPipelineHook(next redis.ProcessPipelineHook) redis.ProcessPipelineHook {
	return next
}
func (h failPaymentCommand) ProcessHook(next redis.ProcessHook) redis.ProcessHook {
	return func(ctx context.Context, cmd redis.Cmder) error {
		if cmd.Name() == string(h) {
			return fmt.Errorf("injected %s failure", h)
		}
		return next(ctx, cmd)
	}
}

func TestX402UnsettledReleaseFailureIsSafeToResign(t *testing.T) {
	fac := &testFacilitator{}
	g, _ := paymentFixture(t, fac, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(503) }))
	path := "/api/beta/analytics/subnets/holders?netuid=64"
	proof := testPayment(t, g, path)
	g.store.AddHook(failPaymentCommand("del"))
	logs := captureLogs(t)
	w := paidCall(g, path, proof)
	if w.Code != 503 || fac.settles.Load() != 0 || !strings.Contains(w.Body.String(), "no payment settled; re-sign is safe") {
		t.Fatalf("misleading failure: %d %s", w.Code, w.Body)
	}
	if !strings.Contains(logs.String(), "injected del failure") {
		t.Fatal("release failure not logged")
	}
}

func TestX402NetuidBoundsBeforePaymentAndDiscovery(t *testing.T) {
	fac := &testFacilitator{}
	g, hits := paymentFixture(t, fac, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { t.Error("out of bounds reached upstream") }))
	for _, tc := range []struct {
		path string
		max  int
	}{
		{"/api/beta/analytics/subnets/metagraph/", 256},
		{"/api/beta/subnets/about?netuid=", 256},
		{"/api/beta/subnets/owner-content?netuid=", 65535},
		{"/api/beta/analytics/subnets/holders?netuid=", 65535},
		{"/api/beta/analytics/subnets/transactions?netuid=", 65535},
	} {
		path := tc.path + fmt.Sprint(tc.max)
		proof := testPayment(t, g, path)
		for _, signature := range []string{"", proof} {
			if w := paidCall(g, tc.path+fmt.Sprint(tc.max+1), signature); w.Code != 400 || w.Header().Get("PAYMENT-REQUIRED") != "" {
				t.Fatalf("invalid bound quoted: %d", w.Code)
			}
		}
		quote := paidCall(g, path, "")
		raw, _ := base64.StdEncoding.DecodeString(quote.Header().Get("PAYMENT-REQUIRED"))
		var body map[string]interface{}
		if err := json.Unmarshal(raw, &body); err != nil {
			t.Fatal(err)
		}
		schema := body["extensions"].(map[string]interface{})["bazaar"].(map[string]interface{})["schema"].(map[string]interface{})
		var check func(map[string]interface{}) bool
		check = func(node map[string]interface{}) bool {
			if n, ok := node["netuid"].(map[string]interface{}); ok {
				if strings.Contains(tc.path, "metagraph") {
					rawPattern, ok := n["pattern"].(string)
					if !ok {
						return false
					}
					pattern := regexp.MustCompile(rawPattern)
					return pattern.MatchString("0") && pattern.MatchString("00256") && !pattern.MatchString("257") && !pattern.MatchString("300")
				}
				return n["maximum"] == float64(tc.max)
			}
			for _, value := range node {
				if child, ok := value.(map[string]interface{}); ok && check(child) {
					return true
				}
			}
			return false
		}
		if !check(schema) {
			t.Fatalf("schema lacks bounds for %s: %s", path, raw)
		}
	}
	if hits.Load() != 0 || fac.verifies.Load() != 0 {
		t.Fatal("bounds checked after payment work")
	}
}

func TestX402FailureDiagnosticsAndOutcomes(t *testing.T) {
	for _, tc := range []struct {
		path, command, outcome, message string
		status                          int
	}{
		{"/api/beta/subnets/about?netuid=257", "", "bad_request", "", 400},
		{"/unsupported", "", "not_found", "", 404},
		{"/api/beta/subnets/about?netuid=1", "evalsha", "payment_error", "injected evalsha failure", 503},
		{"/api/beta/subnets/about?netuid=1", "get", "payment_error", "injected get failure", 503},
		{"/api/beta/subnets/about?netuid=1", "set", "payment_error", "injected set failure", 503},
	} {
		t.Run(tc.outcome+tc.command, func(t *testing.T) {
			g, _ := paymentFixture(t, &testFacilitator{}, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.Write([]byte(`[]`)) }))
			proof := ""
			if tc.command == "get" || tc.command == "set" {
				proof = testPayment(t, g, tc.path)
			}
			if tc.command != "" {
				g.store.AddHook(failPaymentCommand(tc.command))
			}
			logs := captureLogs(t)
			w := paidCall(g, tc.path, proof)
			if w.Code != tc.status || !strings.Contains(logs.String(), `"outcome":"`+tc.outcome+`"`) || !strings.Contains(logs.String(), tc.message) {
				t.Fatalf("status=%d logs=%s", w.Code, logs)
			}
		})
	}
	g, _ := paymentFixture(t, &testFacilitator{}, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {}))
	logs := captureLogs(t)
	// Seed the current and next minute's counter to avoid a minute-boundary race.
	r := httptest.NewRequest("GET", "/api/beta/subnets/about?netuid=1", nil)
	for _, now := range []time.Time{time.Now(), time.Now().Add(time.Minute)} {
		key := fmt.Sprintf("rate:x402:%s:%s", clientIP(r), now.UTC().Format("2006-01-02-15-04"))
		g.store.Set(context.Background(), key, appConfig.publicRateLimit(), time.Minute*2)
	}
	w := httptest.NewRecorder()
	g.ServeHTTP(w, r)
	if w.Code != 429 || !strings.Contains(logs.String(), `"outcome":"rate_limited"`) {
		t.Fatalf("rate limit logs: %d %s", w.Code, logs)
	}
}

func TestX402StartupFailureLeavesProxyAvailable(t *testing.T) {
	g, _ := paymentFixture(t, &testFacilitator{}, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.Write([]byte(`[]`)) }))
	originalGateway, originalClient, originalConfig, originalLookup := paidGateway, client, appConfig, lookupAPIKey
	t.Cleanup(func() {
		paidGateway, client, appConfig, lookupAPIKey = originalGateway, originalClient, originalConfig, originalLookup
	})
	paidGateway, client = nil, g.store
	appConfig = Config{PublicPaths: []string{"/public"}}
	lookupAPIKey = func(context.Context, string) (APIKey, bool, error) {
		return APIKey{KeyID: "subscriber", Tier: "pro", RateLimit: 60}, true, nil
	}
	t.Setenv("X402_ENABLED", "invalid")
	logs := captureLogs(t)
	startX402(context.Background())
	if paidGateway != nil || !strings.Contains(logs.String(), "x402 disabled: initialization failed") {
		t.Fatal("payment startup did not fail closed")
	}
	for _, keyed := range []bool{false, true} {
		path := "/public"
		if keyed {
			path = "/api/beta/analytics/subnets/holders?netuid=64"
		}
		r := httptest.NewRequest("GET", path, nil)
		if keyed {
			r.Header.Set("X-API-Key", "test-key")
		}
		w := httptest.NewRecorder()
		proxyHandler(w, r)
		if w.Code != 200 {
			t.Fatalf("unrelated traffic stopped (keyed=%v): %d %s", keyed, w.Code, w.Body)
		}
	}
}

func TestX402FacilitatorErrorsDoNotLogBodies(t *testing.T) {
	const secret = "private-response-body-and-signature"
	for _, body := range []string{`{"error":"` + secret + `"}`, secret} {
		t.Run(body, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(502)
				w.Write([]byte(body))
			}))
			defer server.Close()
			logs := captureLogs(t)
			f := observedFacilitator{xhttp.NewHTTPFacilitatorClient(&xhttp.FacilitatorConfig{URL: server.URL})}
			payload := []byte(`{"x402Version":2}`)
			requirements := []byte(`{}`)
			for _, operation := range []func(context.Context, []byte, []byte) error{
				func(ctx context.Context, p, r []byte) error { _, err := f.Verify(ctx, p, r); return err },
				func(ctx context.Context, p, r []byte) error { _, err := f.Settle(ctx, p, r); return err },
			} {
				err := operation(context.Background(), payload, requirements)
				if err == nil || strings.Contains(err.Error(), secret) {
					t.Fatalf("unsafe error: %v", err)
				}
			}
			if strings.Contains(logs.String(), secret) || !strings.Contains(logs.String(), "502") {
				t.Fatalf("unsafe/unhelpful log: %s", logs)
			}
		})
	}
}
