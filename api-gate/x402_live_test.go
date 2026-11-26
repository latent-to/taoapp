package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"os"
	"testing"
	"time"

	"github.com/alicebob/miniredis/v2"
	"github.com/redis/go-redis/v9"
	xhttp "github.com/x402-foundation/x402/go/v2/http"
	xtypes "github.com/x402-foundation/x402/go/v2/types"
)

// Opt-in authenticated preflight. Fetches facilitator capabilities and generates
// unsigned quotes only: it never verifies a payment or calls settlement.
func TestX402LivePreflight(t *testing.T) {
	if os.Getenv("X402_LIVE_PREFLIGHT") != "true" {
		t.Skip("set X402_LIVE_PREFLIGHT=true with testnet credentials to run")
	}
	cfg, err := loadX402Config()
	if err != nil {
		t.Fatal(err)
	}
	if !cfg.Enabled || cfg.Network != "eip155:84532" {
		t.Fatal("preflight requires enabled Base Sepolia configuration")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	facilitator := xhttp.NewHTTPFacilitatorClient(&xhttp.FacilitatorConfig{URL: cdpFacilitatorURL, AuthProvider: cdpAuth{cfg.KeyID, cfg.KeySecret}, Timeout: 20 * time.Second})
	db := miniredis.RunT(t)
	store := redis.NewClient(&redis.Options{Addr: db.Addr()})
	defer store.Close()
	gateway, err := newX402Gateway(ctx, cfg, store, facilitator)
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/api/beta/analytics/subnets/metagraph/64", "/api/beta/subnets/about?netuid=64", "/api/beta/subnets/owner-content?netuid=64", "/api/beta/analytics/subnets/holders?netuid=64", "/api/beta/analytics/subnets/transactions?netuid=64"} {
		response := paidCall(gateway, path, "")
		if response.Code != http.StatusPaymentRequired {
			t.Fatalf("%s: expected 402, received %d", path, response.Code)
		}
		data, err := base64.StdEncoding.DecodeString(response.Header().Get("PAYMENT-REQUIRED"))
		if err != nil {
			t.Fatal("invalid quote encoding")
		}
		var quote xtypes.PaymentRequired
		if json.Unmarshal(data, &quote) != nil || len(quote.Accepts) != 1 {
			t.Fatal("invalid quote structure")
		}
		option := quote.Accepts[0]
		if option.Network != cfg.Network || option.PayTo != cfg.PayTo || quote.Extensions["bazaar"] == nil {
			t.Fatal("quote network, recipient, or discovery metadata mismatch")
		}
		t.Logf("%s: 402 quote validated (%s, amount %s atomic units)", path, option.Network, option.Amount)
	}
}
