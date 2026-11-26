package main

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/alicebob/miniredis/v2"
	"github.com/golang-jwt/jwt/v5"
	"github.com/redis/go-redis/v9"
	x402 "github.com/x402-foundation/x402/go/v2"
	xtypes "github.com/x402-foundation/x402/go/v2/types"
)

type testFacilitator struct {
	verifies, settles atomic.Int32
	invalid, fail     bool
	entered, release  chan struct{}
	settleContext     chan context.Context
	rejection         *x402.SettleResponse
	settleError       error
}

func (f *testFacilitator) GetSupported(context.Context) (x402.SupportedResponse, error) {
	return x402.SupportedResponse{Kinds: []x402.SupportedKind{{X402Version: 2, Scheme: "exact", Network: "eip155:84532"}}, Extensions: []string{"bazaar"}}, nil
}
func (f *testFacilitator) Verify(_ context.Context, _ []byte, _ []byte) (*x402.VerifyResponse, error) {
	f.verifies.Add(1)
	return &x402.VerifyResponse{IsValid: !f.invalid, InvalidReason: func() string {
		if f.invalid {
			return "invalid_signature"
		}
		return ""
	}(), Payer: "0x2222222222222222222222222222222222222222"}, nil
}
func (f *testFacilitator) Settle(ctx context.Context, _ []byte, _ []byte) (*x402.SettleResponse, error) {
	f.settles.Add(1)
	if f.settleContext != nil {
		f.settleContext <- ctx
	}
	if f.entered != nil {
		close(f.entered)
		select {
		case <-f.release:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	if f.rejection != nil || f.settleError != nil {
		return f.rejection, f.settleError
	}
	if f.fail {
		return nil, fmt.Errorf("facilitator timed out")
	}
	return &x402.SettleResponse{Success: true, Transaction: "0x123", Network: "eip155:84532", Payer: "0x2222222222222222222222222222222222222222"}, nil
}
func paymentFixture(t *testing.T, fac *testFacilitator, up http.Handler) (*x402Gateway, *atomic.Int32) {
	t.Helper()
	db := miniredis.RunT(t)
	store := redis.NewClient(&redis.Options{Addr: db.Addr()})
	t.Cleanup(func() { store.Close() })
	count := &atomic.Int32{}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { count.Add(1); up.ServeHTTP(w, r) }))
	t.Cleanup(upstream.Close)
	original := targetAPI
	targetAPI = upstream.URL
	t.Cleanup(func() { targetAPI = original })
	cfg := x402Config{Enabled: true, Network: "eip155:84532", PayTo: "0x1111111111111111111111111111111111111111", Origin: "https://api.tao.app", ReadPrice: "$0.005", TransactionsPrice: "$0.01"}
	g, err := newX402Gateway(context.Background(), cfg, store, fac)
	if err != nil {
		t.Fatal(err)
	}
	return g, count
}
func paidCall(g *x402Gateway, path, signature string) *httptest.ResponseRecorder {
	r := httptest.NewRequest("GET", path, nil)
	r.Header.Set("PAYMENT-SIGNATURE", signature)
	w := httptest.NewRecorder()
	g.ServeHTTP(w, r)
	return w
}
func testPayment(t *testing.T, g *x402Gateway, path string) string {
	t.Helper()
	w := paidCall(g, path, "")
	if w.Code != 402 {
		t.Fatalf("quote: %d %s", w.Code, w.Body)
	}
	data, err := base64.StdEncoding.DecodeString(w.Header().Get("PAYMENT-REQUIRED"))
	if err != nil {
		t.Fatal(err)
	}
	var quote xtypes.PaymentRequired
	if err = json.Unmarshal(data, &quote); err != nil {
		t.Fatal(err)
	}
	if len(quote.Accepts) != 1 || quote.Extensions["bazaar"] == nil {
		t.Fatalf("missing payment/discovery: %s", data)
	}
	if !strings.HasPrefix(quote.Resource.URL, "https://api.tao.app/") {
		t.Fatalf("bad resource %s", quote.Resource.URL)
	}
	payload := xtypes.PaymentPayload{X402Version: 2, Accepted: quote.Accepts[0], Resource: quote.Resource, Payload: map[string]interface{}{"signature": "0xtest", "authorization": map[string]interface{}{"from": "0x2222222222222222222222222222222222222222", "to": quote.Accepts[0].PayTo, "value": quote.Accepts[0].Amount, "validAfter": "0", "validBefore": fmt.Sprint(time.Now().Add(time.Minute).Unix()), "nonce": "0x123"}}}
	data, _ = json.Marshal(payload)
	return base64.StdEncoding.EncodeToString(data)
}
func TestX402PaymentAndReplay(t *testing.T) {
	fac := &testFacilitator{}
	g, hits := paymentFixture(t, fac, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("PAYMENT-SIGNATURE") != "" || r.Header.Get("X-Key-ID") != "" {
			t.Error("untrusted headers forwarded")
		}
		w.Write([]byte(`[{"coldkey":"test"}]`))
	}))
	path := "/api/beta/analytics/subnets/holders?netuid=64"
	signature := testPayment(t, g, path)
	receipts := map[string]bool{}
	for i := 0; i < 2; i++ {
		w := paidCall(g, path, signature)
		if w.Code != 200 || w.Header().Get("PAYMENT-RESPONSE") == "" {
			t.Fatalf("payment: %d %s", w.Code, w.Body)
		}
		receipts[w.Header().Get("PAYMENT-RESPONSE")] = true
	}
	// A replay re-fetches current data with the original receipt; it never settles again.
	if fac.settles.Load() != 1 || hits.Load() != 2 || len(receipts) != 1 {
		t.Fatalf("replay: settles=%d upstream=%d receipts=%d", fac.settles.Load(), hits.Load(), len(receipts))
	}
	if w := paidCall(g, strings.Replace(path, "64", "4", 1), signature); w.Code != 409 {
		t.Fatalf("cross-query replay: %d", w.Code)
	}
}
func TestX402FailurePaths(t *testing.T) {
	for _, tc := range []struct {
		name           string
		invalid, fail  bool
		upStatus, want int
		settles, hits  int32
	}{{"invalid", true, false, 200, 402, 0, 0}, {"upstream", false, false, 500, 500, 0, 2}, {"settlement", false, true, 200, 502, 1, 1}} {
		t.Run(tc.name, func(t *testing.T) {
			fac := &testFacilitator{invalid: tc.invalid, fail: tc.fail}
			g, hits := paymentFixture(t, fac, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(tc.upStatus)
				w.Write([]byte(`{"secret":"paid-data"}`))
			}))
			path := "/api/beta/analytics/subnets/metagraph/64"
			signature := testPayment(t, g, path)
			for i := 0; i < 2; i++ {
				w := paidCall(g, path, signature)
				if w.Code != tc.want || strings.Contains(w.Body.String(), "paid-data") {
					t.Fatalf("failure leaked or wrong code: %d %s", w.Code, w.Body)
				}
			}
			if fac.settles.Load() != tc.settles || hits.Load() != tc.hits {
				t.Fatalf("unexpected calls settles=%d upstream=%d", fac.settles.Load(), hits.Load())
			}
		})
	}
}
func TestX402ConcurrentRetry(t *testing.T) {
	fac := &testFacilitator{entered: make(chan struct{}), release: make(chan struct{})}
	g, _ := paymentFixture(t, fac, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte(`[]`)) }))
	path := "/api/beta/analytics/subnets/holders?netuid=64"
	signature := testPayment(t, g, path)
	done := make(chan *httptest.ResponseRecorder, 1)
	go func() { done <- paidCall(g, path, signature) }()
	<-fac.entered
	if w := paidCall(g, path, signature); w.Code != 409 {
		t.Errorf("pending duplicate: %d", w.Code)
	}
	close(fac.release)
	if w := <-done; w.Code != 200 {
		t.Fatalf("original payment: %d", w.Code)
	}
	if fac.settles.Load() != 1 {
		t.Fatal("duplicate settlement")
	}
}
func TestX402QueryBoundsAndCORS(t *testing.T) {
	fac := &testFacilitator{}
	g, hits := paymentFixture(t, fac, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte(`[]`)) }))
	for _, path := range []string{"/api/beta/analytics/subnets/holders?netuid=64&netuid=4", "/api/beta/analytics/subnets/holders?netuid=64&foo=1", "/api/beta/analytics/subnets/transactions?netuid=64&page_size=101", "/api/beta/analytics/subnets/transactions?netuid=64&start=2025-02-13"} {
		if w := paidCall(g, path, ""); w.Code != 400 {
			t.Errorf("expected 400 for %s: %d", path, w.Code)
		}
	}
	w := paidCall(g, "/api/beta/subnets/about?netuid=64", "")
	if w.Header().Get("Access-Control-Allow-Origin") != "*" || !strings.Contains(w.Header().Get("Access-Control-Expose-Headers"), "PAYMENT-REQUIRED") {
		t.Fatal("missing payment CORS")
	}
	if hits.Load() != 0 || fac.verifies.Load() != 0 {
		t.Fatal("unpaid request reached protected data")
	}
}
func TestCDPAuthenticationJWT(t *testing.T) {
	pub, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	headers, err := (cdpAuth{"test-key", base64.StdEncoding.EncodeToString(private)}).GetAuthHeaders(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	for name, h := range map[string]map[string]string{"verify": headers.Verify, "settle": headers.Settle, "supported": headers.Supported} {
		token, err := jwt.Parse(strings.TrimPrefix(h["Authorization"], "Bearer "), func(token *jwt.Token) (interface{}, error) { return pub, nil }, jwt.WithValidMethods([]string{"EdDSA"}))
		if err != nil {
			t.Fatal(err)
		}
		claims := token.Claims.(jwt.MapClaims)
		method := "POST"
		if name == "supported" {
			method = "GET"
		}
		if fmt.Sprint(claims["uris"]) != "["+method+" api.cdp.coinbase.com/platform/v2/x402/"+name+"]" {
			t.Fatalf("wrong URI claim: %v", claims)
		}
	}
}
func TestX402DisabledAndMainnetGuard(t *testing.T) {
	t.Setenv("X402_ENABLED", "")
	cfg, err := loadX402Config()
	if err != nil || cfg.Enabled {
		t.Fatal("must default disabled")
	}
	t.Setenv("X402_ENABLED", "true")
	t.Setenv("X402_NETWORK", "eip155:8453")
	t.Setenv("X402_ALLOW_MAINNET", "")
	if _, err := loadX402Config(); err == nil {
		t.Fatal("mainnet not guarded")
	}
	original := paidGateway
	paidGateway = nil
	t.Cleanup(func() { paidGateway = original })
	r := httptest.NewRequest("GET", "/api/beta/analytics/subnets/holders?netuid=64", nil)
	w := httptest.NewRecorder()
	proxyHandler(w, r)
	if w.Code != 401 {
		t.Fatalf("disabled behavior changed: %d", w.Code)
	}
}

func TestX402AllRoutesAndTamperedQuote(t *testing.T) {
	fac := &testFacilitator{}
	g, hits := paymentFixture(t, fac, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte(`[]`)) }))
	for _, route := range paidRoutes {
		path := strings.ReplaceAll(route.Path, "{netuid}", "64")
		if !route.Metagraph {
			path += "?netuid=64"
		}
		signature := testPayment(t, g, path)
		data, _ := base64.StdEncoding.DecodeString(signature)
		var payload xtypes.PaymentPayload
		json.Unmarshal(data, &payload)
		payload.Accepted.Amount = "1"
		data, _ = json.Marshal(payload)
		w := paidCall(g, path, base64.StdEncoding.EncodeToString(data))
		if w.Code != 402 {
			t.Fatalf("underpaid quote accepted on %s: %d %s", path, w.Code, w.Body)
		}
	}
	if hits.Load() != 0 || fac.settles.Load() != 0 {
		t.Fatal("tampered quote reached backend or settlement")
	}
}

func TestX402TransactionNormalization(t *testing.T) {
	now := time.Date(2026, 10, 5, 12, 0, 0, 0, time.UTC)
	r := httptest.NewRequest("GET", "/api/beta/analytics/subnets/transactions?netuid=64&search=test", nil)
	if err := validatePaidQuery(r, x402Route(r.URL.Path), now); err != nil {
		t.Fatal(err)
	}
	if r.URL.Query().Get("start") != "2026-10-03T12:00:00Z" || r.URL.Query().Get("end") != "2026-10-05T12:00:00Z" {
		t.Fatalf("search wasn't bounded: %s", r.URL)
	}
}

func TestX402RateLimitAndRedisFailure(t *testing.T) {
	fac := &testFacilitator{}
	g, hits := paymentFixture(t, fac, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte(`[]`)) }))
	original := appConfig
	appConfig.PublicRateLimit = 1
	t.Cleanup(func() { appConfig = original })
	path := "/api/beta/analytics/subnets/holders?netuid=64"
	if w := paidCall(g, path, ""); w.Code != 402 {
		t.Fatalf("quote: %d", w.Code)
	}
	if w := paidCall(g, path, ""); w.Code != 429 || w.Header().Get("Retry-After") == "" {
		t.Fatalf("limit: %d", w.Code)
	}
	g.store.Close()
	if w := paidCall(g, path, ""); w.Code != 503 {
		t.Fatalf("Redis failure must fail closed: %d", w.Code)
	}
	if hits.Load() != 0 || fac.verifies.Load() != 0 {
		t.Fatal("limited request reached payments")
	}
}

func TestX402UpstreamRedirectAndInvalidJSON(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status int
		body   string
	}{{"redirect", 302, `[]`}, {"invalid JSON", 200, "not-json"}, {"oversize", 200, strings.Repeat(" ", x402MaxResponse+1)}} {
		t.Run(tc.name, func(t *testing.T) {
			fac := &testFacilitator{}
			g, _ := paymentFixture(t, fac, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Location", "https://example.invalid")
				w.WriteHeader(tc.status)
				w.Write([]byte(tc.body))
			}))
			path := "/api/beta/analytics/subnets/holders?netuid=64"
			sig := testPayment(t, g, path)
			if w := paidCall(g, path, sig); w.Code != 502 {
				t.Fatalf("bad upstream: %d", w.Code)
			}
			if fac.settles.Load() != 0 {
				t.Fatal("settled for unusable data")
			}
		})
	}
}
