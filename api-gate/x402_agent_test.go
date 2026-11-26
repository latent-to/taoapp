package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/alicebob/miniredis/v2"
	"github.com/redis/go-redis/v9"
	x402 "github.com/x402-foundation/x402/go/v2"
	xhttp "github.com/x402-foundation/x402/go/v2/http"
	evmclient "github.com/x402-foundation/x402/go/v2/mechanisms/evm/exact/client"
	evmsigner "github.com/x402-foundation/x402/go/v2/signers/evm"
)

type agentTestUpstream struct{ key string }

func (a agentTestUpstream) RoundTrip(r *http.Request) (*http.Response, error) {
	if r.Method != "GET" || r.URL.Scheme != "https" || r.URL.Host != "api.tao.app" || r.URL.Path != "/api/beta/analytics/subnets/holders" || r.URL.RawQuery != "netuid=64" {
		return nil, fmt.Errorf("upstream outside test allowlist")
	}
	r = r.Clone(r.Context())
	r.Header.Set("X-API-Key", a.key)
	return http.DefaultTransport.RoundTrip(r)
}

type agentTestTransport struct {
	signature, journal string
	calls              int
}

func (a *agentTestTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	a.calls++
	if signature := r.Header.Get("PAYMENT-SIGNATURE"); signature != "" {
		if a.signature != "" && a.signature != signature {
			return nil, fmt.Errorf("refusing a second payment authorization")
		}
		a.signature = signature
		// Save the same proof before submitting it. The ignored journal also prevents
		// an accidental rerun from generating another payment after an uncertain result.
		data, _ := json.Marshal(map[string]string{"state": "signed", "signature": signature, "url": r.URL.String()})
		if err := os.WriteFile(a.journal, data, 0600); err != nil {
			return nil, fmt.Errorf("could not persist payment attempt")
		}
	}
	return http.DefaultTransport.RoundTrip(r)
}

// Opt-in integration test with a real, headless x402 buyer. Only test USDC on
// Base Sepolia is accepted, with one authorization capped at 0.005 test USDC.
// No normal test run reaches CDP or signs a payment.
func TestX402AgentPayment(t *testing.T) {
	if os.Getenv("X402_AGENT_PAYMENT") != "true" {
		t.Skip("opt-in headless testnet settlement")
	}
	cfg, err := loadX402Config()
	if err != nil {
		t.Fatal(err)
	}
	if !cfg.Enabled || cfg.Network != "eip155:84532" || cfg.ReadPrice != "$0.005" {
		t.Fatal("requires enabled Base Sepolia and $0.005 reads")
	}
	signer, err := evmsigner.NewClientSignerFromPrivateKey(os.Getenv("X402_BUYER_PRIVATE_KEY"))
	if err != nil {
		t.Fatal("valid local test buyer key required")
	}
	if !strings.EqualFold(signer.Address(), os.Getenv("X402_TEST_BUYER")) || strings.EqualFold(signer.Address(), cfg.PayTo) {
		t.Fatal("buyer key must match the separate configured test buyer")
	}
	if os.Getenv("TAO_API_KEY") == "" {
		t.Fatal("server-side TAO_API_KEY required for the live data read")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	db := miniredis.RunT(t)
	store := redis.NewClient(&redis.Options{Addr: db.Addr()})
	defer store.Close()
	facilitator := xhttp.NewHTTPFacilitatorClient(&xhttp.FacilitatorConfig{URL: cdpFacilitatorURL, AuthProvider: cdpAuth{cfg.KeyID, cfg.KeySecret}, Timeout: 25 * time.Second})
	gateway, err := newX402Gateway(ctx, cfg, store, facilitator)
	if err != nil {
		t.Fatal(err)
	}
	original := targetAPI
	targetAPI = "https://api.tao.app"
	defer func() { targetAPI = original }()
	gateway.upstream.Transport = agentTestUpstream{os.Getenv("TAO_API_KEY")}
	server := httptest.NewServer(gateway)
	defer server.Close()
	gateway.cfg.Origin = server.URL
	url := server.URL + "/api/beta/analytics/subnets/holders?netuid=64"
	// Check the data source before generating any payment authorization.
	probe, err := http.NewRequestWithContext(ctx, "GET", url, nil)
	if err != nil {
		t.Fatal(err)
	}
	if result := gateway.fetch(probe); result.Status != 200 {
		t.Fatalf("upstream preflight failed: %d; no payment attempted", result.Status)
	}
	journal := ".env.x402-agent-attempt.json"
	marker, err := os.OpenFile(journal, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		t.Fatal("an attempt journal already exists or cannot be created; inspect/reconcile it before any new payment")
	}
	_, writeErr := marker.WriteString(`{"state":"started"}`)
	closeErr := marker.Close()
	if writeErr != nil || closeErr != nil {
		t.Fatal("could not initialize attempt journal; no payment attempted")
	}
	transport := &agentTestTransport{journal: journal}
	created := false
	buyer := x402.Newx402Client(x402.WithBeforePaymentCreationHook(func(payment x402.PaymentCreationContext) (*x402.BeforePaymentCreationHookResult, error) {
		option := payment.SelectedRequirements
		if created || payment.Version != 2 || option.GetNetwork() != "eip155:84532" || option.GetScheme() != "exact" || option.GetAmount() != "5000" || !strings.EqualFold(option.GetAsset(), "0x036CbD53842c5426634e7929541eC2318f3dCF7e") || !strings.EqualFold(option.GetPayTo(), cfg.PayTo) {
			return &x402.BeforePaymentCreationHookResult{Abort: true, Reason: "test payment outside authorized network, asset, recipient or budget"}, nil
		}
		created = true
		t.Log("Agent received 402, accepted 0.005 test-USDC quote, and is signing locally.")
		return nil, nil
	})).Register("eip155:84532", evmclient.NewExactEvmScheme(signer, nil))
	agent := xhttp.WrapHTTPClientWithPayment(&http.Client{Transport: transport, Timeout: 75 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}, xhttp.Newx402HTTPClient(buyer))
	req, _ := http.NewRequestWithContext(ctx, "GET", url, nil)
	response, err := agent.Do(req)
	if err != nil {
		t.Fatalf("agent request failed; preserve the attempt journal: %v", err)
	}
	defer response.Body.Close()
	data, err := io.ReadAll(io.LimitReader(response.Body, x402MaxResponse+1))
	if err != nil {
		t.Fatal("response read failed; preserve attempt journal")
	}
	if response.StatusCode != 200 {
		t.Fatalf("gateway status %d: %s; do not authorize another payment until reconciled", response.StatusCode, data)
	}
	receiptBytes, err := base64.StdEncoding.DecodeString(response.Header.Get("PAYMENT-RESPONSE"))
	if err != nil {
		t.Fatal("missing settlement receipt")
	}
	var receipt x402.SettleResponse
	if json.Unmarshal(receiptBytes, &receipt) != nil || !receipt.Success || receipt.Network != "eip155:84532" {
		t.Fatal("settlement not confirmed")
	}
	var rows []json.RawMessage
	if json.Unmarshal(data, &rows) != nil {
		t.Fatal("invalid holder response")
	}
	retry, _ := http.NewRequestWithContext(ctx, "GET", url, nil)
	retry.Header.Set("PAYMENT-SIGNATURE", transport.signature)
	replay, err := http.DefaultClient.Do(retry)
	if err != nil {
		t.Fatal("retry failed after successful settlement")
	}
	defer replay.Body.Close()
	replayBody, err := io.ReadAll(io.LimitReader(replay.Body, x402MaxResponse+1))
	if err != nil {
		t.Fatal(err)
	}
	if replay.StatusCode != 200 || !bytes.Equal(data, replayBody) || replay.Header.Get("PAYMENT-RESPONSE") != response.Header.Get("PAYMENT-RESPONSE") {
		t.Fatal("identical signed retry did not return identical data and receipt")
	}
	summary, _ := json.Marshal(map[string]interface{}{"state": "complete", "transaction": receipt.Transaction, "network": receipt.Network, "buyer": signer.Address(), "amount": "5000", "rows": len(rows), "retryVerified": true})
	if err := os.WriteFile(journal, summary, 0600); err != nil {
		t.Fatal("settlement succeeded but result journal write failed")
	}
	t.Logf("Agent settlement succeeded: transaction=%s holder_rows=%d initial_http_calls=%d identical_retry=true", receipt.Transaction, len(rows), transport.calls)
}
