package main

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/coinbase/cdp-sdk/go/auth"
	"github.com/redis/go-redis/v9"
	log "github.com/sirupsen/logrus"
	x402 "github.com/x402-foundation/x402/go/v2"
	"github.com/x402-foundation/x402/go/v2/extensions/bazaar"
	xhttp "github.com/x402-foundation/x402/go/v2/http"
	"github.com/x402-foundation/x402/go/v2/http/nethttp"
	evm "github.com/x402-foundation/x402/go/v2/mechanisms/evm/exact/server"
)

const cdpFacilitatorURL = "https://api.cdp.coinbase.com/platform/v2/x402"
const x402MaxResponse = 16 << 20
const x402RetryTTL = 10 * time.Minute
const x402SettlementTimeout = 30 * time.Second

var paidGateway *x402Gateway
var receivingAddressPattern = regexp.MustCompile(`^0x[0-9a-fA-F]{40}$`)
var paymentPricePattern = regexp.MustCompile(`^\$[0-9]+(\.[0-9]{1,6})?$`)
var subnetPaymentPath = regexp.MustCompile(`^/api/beta/analytics/subnets/metagraph/[0-9]+$`)

type x402Config struct {
	Enabled                                              bool
	Network, PayTo, Origin, ReadPrice, TransactionsPrice string
	KeyID, KeySecret                                     string
}

func loadX402Config() (x402Config, error) {
	cfg := x402Config{Network: "eip155:84532", Origin: "https://api.tao.app", ReadPrice: "$0.005", TransactionsPrice: "$0.01"}
	raw := os.Getenv("X402_ENABLED")
	if raw != "" {
		enabled, err := strconv.ParseBool(raw)
		if err != nil {
			return cfg, fmt.Errorf("X402_ENABLED must be true or false")
		}
		cfg.Enabled = enabled
	}
	if !cfg.Enabled {
		return cfg, nil
	}
	for name, dest := range map[string]*string{"X402_NETWORK": &cfg.Network, "X402_PAY_TO": &cfg.PayTo, "X402_PUBLIC_ORIGIN": &cfg.Origin, "X402_READ_PRICE": &cfg.ReadPrice, "X402_TRANSACTIONS_PRICE": &cfg.TransactionsPrice, "CDP_API_KEY_ID": &cfg.KeyID, "CDP_API_KEY_SECRET": &cfg.KeySecret} {
		if value := strings.TrimSpace(os.Getenv(name)); value != "" {
			*dest = value
		}
	}
	if cfg.Network != "eip155:84532" && cfg.Network != "eip155:8453" {
		return cfg, fmt.Errorf("X402_NETWORK must be Base Sepolia or Base")
	}
	allowMainnet := false
	if raw := os.Getenv("X402_ALLOW_MAINNET"); raw != "" {
		var err error
		allowMainnet, err = strconv.ParseBool(raw)
		if err != nil {
			return cfg, fmt.Errorf("X402_ALLOW_MAINNET must be true or false")
		}
	}
	if cfg.Network == "eip155:8453" && !allowMainnet {
		return cfg, fmt.Errorf("Base mainnet requires X402_ALLOW_MAINNET=true")
	}
	if !receivingAddressPattern.MatchString(cfg.PayTo) || cfg.PayTo == "0x0000000000000000000000000000000000000000" {
		return cfg, fmt.Errorf("X402_PAY_TO must be a nonzero EVM receiving address")
	}
	u, err := url.Parse(cfg.Origin)
	if err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") || (u.Scheme != "https" && !(u.Scheme == "http" && (u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1"))) {
		return cfg, fmt.Errorf("X402_PUBLIC_ORIGIN must be an HTTPS origin (HTTP allowed on localhost)")
	}
	cfg.Origin = strings.TrimSuffix(cfg.Origin, "/")
	for _, price := range []string{cfg.ReadPrice, cfg.TransactionsPrice} {
		if !paymentPricePattern.MatchString(price) {
			return cfg, fmt.Errorf("x402 prices must be dollar amounts with at most six decimals")
		}
		amount, _ := strconv.ParseFloat(price[1:], 64)
		if amount <= 0 || amount > 1 {
			return cfg, fmt.Errorf("x402 prices must be greater than zero and at most $1")
		}
	}
	if cfg.KeyID == "" || cfg.KeySecret == "" {
		return cfg, fmt.Errorf("x402 requires CDP_API_KEY_ID and CDP_API_KEY_SECRET")
	}
	return cfg, nil
}

// Use Coinbase's signer; secrets never enter responses, logs, or frontend configuration.
type cdpAuth struct{ keyID, secret string }

func (a cdpAuth) GetAuthHeaders(ctx context.Context) (xhttp.AuthHeaders, error) {
	headers := xhttp.AuthHeaders{}
	for path, dest := range map[string]*map[string]string{"verify": &headers.Verify, "settle": &headers.Settle, "supported": &headers.Supported} {
		method := "POST"
		if path == "supported" {
			method = "GET"
		}
		token, err := auth.GenerateJWT(auth.JwtOptions{KeyID: a.keyID, KeySecret: a.secret, RequestMethod: method, RequestHost: "api.cdp.coinbase.com", RequestPath: "/platform/v2/x402/" + path, ExpiresIn: 120})
		if err != nil {
			return headers, fmt.Errorf("could not sign CDP authentication token")
		}
		*dest = map[string]string{"Authorization": "Bearer " + token}
	}
	return headers, nil
}

type paidRoute struct {
	Path, Description       string
	Transactions, Metagraph bool
	MaxNetuid               int
	Output                  interface{}
}

var paidRoutes = []paidRoute{
	{Path: "/api/beta/analytics/subnets/metagraph/{netuid}", Description: "Bittensor subnet neurons, hotkeys, coldkeys, incentive and emission; optional UTC timestamp", Metagraph: true, MaxNetuid: 256, Output: []interface{}{map[string]interface{}{"netuid": 64, "uid": 1, "coldkey": "SS58_COLDKEY", "hotkey": "SS58_HOTKEY", "incentive": 0.01}}},
	{Path: "/api/beta/subnets/about", Description: "Curated Bittensor subnet description, team and resource links; null when absent", MaxNetuid: 256, Output: map[string]interface{}{"title": "Chutes"}},
	{Path: "/api/beta/subnets/owner-content", Description: "Owner-authored subnet identity and About payload; 404 when absent", MaxNetuid: 65535, Output: map[string]interface{}{"netuid": 64, "payload": map[string]interface{}{"about": map[string]interface{}{}}}},
	{Path: "/api/beta/analytics/subnets/holders", Description: "Subnet alpha holders, coldkeys, stake, ownership and profit/loss", MaxNetuid: 65535, Output: []interface{}{map[string]interface{}{"coldkey": "SS58_COLDKEY", "total_alpha_stake": 100}}},
	{Path: "/api/beta/analytics/subnets/transactions", Description: "Subnet staking transactions, up to 100 rows per paid request, UTC range up to 31 days", Transactions: true, MaxNetuid: 65535, Output: map[string]interface{}{"data": []interface{}{}, "total": 0, "page": 1, "page_size": 100, "next_page": nil}},
}

func x402Route(path string) *paidRoute {
	path = strings.TrimSuffix(path, "/")
	for i := range paidRoutes {
		route := &paidRoutes[i]
		if path == route.Path || (route.Metagraph && subnetPaymentPath.MatchString(path)) {
			return route
		}
	}
	return nil
}
func x402Routes(cfg x402Config) (xhttp.RoutesConfig, error) {
	routes := xhttp.RoutesConfig{}
	for _, route := range paidRoutes {
		props := map[string]interface{}{"netuid": map[string]interface{}{"type": "integer", "minimum": paidMinNetuid(&route), "maximum": route.MaxNetuid}}
		required := []string{"netuid"}
		input := map[string]interface{}{"netuid": 64}
		opts := []bazaar.DeclareDiscoveryExtensionOpts{}
		if route.Metagraph {
			props = map[string]interface{}{"timestamp": map[string]interface{}{"type": "string", "description": "UTC historical timestamp"}}
			required = []string{}
			input = map[string]interface{}{}
			opts = append(opts, bazaar.DeclareDiscoveryExtensionOpts{PathParamsSchema: bazaar.JSONSchema{"type": "object", "properties": map[string]interface{}{"netuid": map[string]interface{}{"type": "string", "pattern": paidNetuidPattern(&route)}}, "required": []string{"netuid"}}})
		}
		price := cfg.ReadPrice
		if route.Transactions {
			price = cfg.TransactionsPrice
			for _, name := range []string{"search", "coldkey", "start", "end"} {
				props[name] = map[string]interface{}{"type": "string"}
			}
			props["page"] = map[string]interface{}{"type": "integer", "minimum": 1, "maximum": 100}
			props["page_size"] = map[string]interface{}{"type": "integer", "minimum": 1, "maximum": 100}
		}
		extension, err := bazaar.DeclareDiscoveryExtension(bazaar.MethodGET, input, bazaar.JSONSchema{"type": "object", "properties": props, "required": required, "additionalProperties": false}, "", &bazaar.OutputConfig{Example: route.Output, Schema: paidOutputSchema(route)}, opts...)
		if err != nil {
			return nil, err
		}
		routes["GET "+strings.ReplaceAll(route.Path, "{netuid}", ":netuid")] = xhttp.RouteConfig{Accepts: xhttp.PaymentOptions{{Scheme: "exact", Network: x402.Network(cfg.Network), PayTo: cfg.PayTo, Price: price, MaxTimeoutSeconds: 300}}, Description: route.Description, MimeType: "application/json", Extensions: map[string]interface{}{"bazaar": extension}}
	}
	return routes, nil
}

// Schemas describe stable response fields while allowing the API to add fields.
func paidOutputSchema(route paidRoute) bazaar.JSONSchema {
	row := map[string]interface{}{"type": "object"}
	if route.Metagraph {
		row["properties"] = map[string]interface{}{"uid": map[string]interface{}{"type": "integer"}, "netuid": map[string]interface{}{"type": "integer"}, "coldkey": map[string]interface{}{"type": "string"}, "hotkey": map[string]interface{}{"type": "string"}, "incentive": map[string]interface{}{"type": "number"}}
		return bazaar.JSONSchema{"type": "array", "items": row}
	}
	if strings.HasSuffix(route.Path, "/holders") {
		row["properties"] = map[string]interface{}{"coldkey": map[string]interface{}{"type": "string"}, "total_alpha_stake": map[string]interface{}{"type": "number"}}
		return bazaar.JSONSchema{"type": "array", "items": row}
	}
	if route.Transactions {
		return bazaar.JSONSchema{"type": "object", "properties": map[string]interface{}{"data": map[string]interface{}{"type": "array", "items": row}, "total": map[string]interface{}{"type": "integer"}, "page": map[string]interface{}{"type": "integer"}, "page_size": map[string]interface{}{"type": "integer"}, "next_page": map[string]interface{}{"type": []string{"integer", "null"}}}, "required": []string{"data", "total", "page", "page_size", "next_page"}}
	}
	if strings.HasSuffix(route.Path, "/about") {
		return bazaar.JSONSchema{"type": []string{"object", "null"}}
	}
	return bazaar.JSONSchema{"type": "object", "properties": map[string]interface{}{"netuid": map[string]interface{}{"type": "integer"}, "payload": map[string]interface{}{"type": "object"}}}
}

type x402Gateway struct {
	cfg      x402Config
	server   *xhttp.HTTPServer
	store    *redis.Client
	upstream *http.Client
}

func newX402Gateway(ctx context.Context, cfg x402Config, store *redis.Client, facilitator x402.FacilitatorClient) (*x402Gateway, error) {
	routes, err := x402Routes(cfg)
	if err != nil {
		return nil, err
	}
	server := xhttp.Newx402HTTPResourceServer(routes, x402.WithFacilitatorClient(observedFacilitator{facilitator}))
	server.Register(x402.Network(cfg.Network), evm.NewExactEvmScheme())
	server.RegisterExtension(bazaar.BazaarResourceServerExtension)
	if err := server.Initialize(ctx); err != nil {
		return nil, fmt.Errorf("x402 facilitator initialization failed: %w", err)
	}
	return &x402Gateway{cfg: cfg, server: server, store: store, upstream: &http.Client{Timeout: 25 * time.Second, CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}}, nil
}
func initX402(ctx context.Context) error {
	cfg, err := loadX402Config()
	if err != nil || !cfg.Enabled {
		return err
	}
	provider := cdpAuth{cfg.KeyID, cfg.KeySecret}
	if _, err := provider.GetAuthHeaders(ctx); err != nil {
		return err
	}
	facilitator := xhttp.NewHTTPFacilitatorClient(&xhttp.FacilitatorConfig{URL: cdpFacilitatorURL, AuthProvider: provider, Timeout: 20 * time.Second})
	// Payment state shares the API-key store. Replay records never hold response
	// bodies (see paidResponse), so their footprint is comparable to rate counters.
	paidGateway, err = newX402Gateway(ctx, cfg, client, facilitator)
	return err
}

type paymentAdapter struct {
	*nethttp.NetHTTPAdapter
	resource string
}

func (a paymentAdapter) GetURL() string          { return a.resource }
func (a paymentAdapter) GetAcceptHeader() string { return "application/json" }

// Validate before issuing a quote or doing payment work. Paid queries are bounded
// independently of keyed tiers; unknown and duplicate parameters are rejected.
func validatePaidQuery(r *http.Request, route *paidRoute, now time.Time) error {
	q, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		return fmt.Errorf("invalid query")
	}
	allowed := map[string]bool{"netuid": true}
	if route.Metagraph {
		allowed = map[string]bool{"timestamp": true}
	}
	if route.Transactions {
		for _, name := range []string{"page", "page_size", "search", "coldkey", "start", "end"} {
			allowed[name] = true
		}
	}
	for key, values := range q {
		if !allowed[key] || len(values) != 1 || len(values[0]) > 256 {
			return fmt.Errorf("unsupported, repeated, or oversized query parameter")
		}
	}
	netuid := q.Get("netuid")
	if route.Metagraph {
		netuid = r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:]
	}
	n, err := strconv.Atoi(netuid)
	if err != nil || n < paidMinNetuid(route) || n > route.MaxNetuid {
		return fmt.Errorf("netuid must be between %d and %d", paidMinNetuid(route), route.MaxNetuid)
	}
	if route.Transactions {
		for _, key := range []string{"page", "page_size"} {
			if value := q.Get(key); value != "" {
				n, err := strconv.Atoi(value)
				if err != nil || n < 1 || n > 100 {
					return fmt.Errorf("%s must be between 1 and 100", key)
				}
			}
		}
		end := now.UTC().Truncate(time.Minute)
		if q.Get("end") != "" {
			end, err = parsePaidTime(q.Get("end"))
			if err != nil {
				return err
			}
		}
		start := end.Add(-48 * time.Hour)
		if q.Get("start") != "" {
			start, err = parsePaidTime(q.Get("start"))
			if err != nil {
				return err
			}
		}
		if end.Before(start) || end.Sub(start) > 31*24*time.Hour {
			return fmt.Errorf("x402 transaction date range must be at most 31 days")
		}
		// Explicit bounds keep searches from expanding to all history. Preserve
		// supplied dates so retries with a signed payment identify the same resource.
		q.Set("start", start.Format(time.RFC3339Nano))
		q.Set("end", end.Format(time.RFC3339Nano))
		r.URL.RawQuery = q.Encode()
	}
	return nil
}

// Bazaar path values are strings, so numeric bounds must be a string pattern.
func paidNetuidPattern(route *paidRoute) string {
	values := make([]string, 0, route.MaxNetuid+1)
	for n := paidMinNetuid(route); n <= route.MaxNetuid; n++ {
		values = append(values, strconv.Itoa(n))
	}
	return "^0*(" + strings.Join(values, "|") + ")$"
}
func paidMinNetuid(route *paidRoute) int {
	if route.Metagraph || strings.HasSuffix(route.Path, "/holders") {
		return 0
	}
	return 1
}
func parsePaidTime(value string) (time.Time, error) {
	if seconds, err := strconv.ParseInt(value, 10, 64); err == nil && seconds >= 0 && seconds <= 253402300799 {
		return time.Unix(seconds, 0).UTC(), nil
	}
	for _, layout := range []string{time.RFC3339Nano, "2006-01-02T15:04:05", "2006-01-02"} {
		if t, err := time.Parse(layout, value); err == nil {
			return t, nil
		}
	}
	return time.Time{}, fmt.Errorf("use an ISO 8601 UTC date or Unix timestamp in seconds")
}

// paidResponse is both the HTTP response and, once settled, the replay record.
// Only the receipt is persisted: status, settlement headers, request binding and
// a body digest. The body is never written to Redis; a replay re-fetches upstream.
// This keeps every record near 1 KB regardless of payload size, so paid traffic
// cannot exhaust the shared store's memory or evict API-key and quota entries.
type paidResponse struct {
	Fingerprint string
	RequestID   string
	Status      int
	Header      http.Header
	BodyHash    string `json:",omitempty"`
	Body        []byte `json:"-"`
}

func bodyDigest(body []byte) string {
	return fmt.Sprintf("%x", sha256.Sum256(body))
}

func paymentResponse(status int, message string) paidResponse {
	b, _ := json.Marshal(map[string]string{"error": message})
	return paidResponse{Status: status, Header: http.Header{"Content-Type": []string{"application/json"}}, Body: b}
}
func writePaidResponse(w http.ResponseWriter, response paidResponse) {
	for k, v := range response.Header {
		w.Header()[k] = v
	}
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(response.Status)
	_, _ = w.Write(response.Body)
}
func instructionResponse(in *xhttp.HTTPResponseInstructions) paidResponse {
	if in == nil {
		return paymentResponse(503, "Payment service unavailable")
	}
	result := paidResponse{Status: in.Status, Header: http.Header{}}
	for k, v := range in.Headers {
		result.Header.Set(k, v)
	}
	result.Header.Set("Content-Type", "application/json")
	result.Body, _ = json.Marshal(in.Body)
	return result
}

func (g *x402Gateway) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	requestID := resolveRequestID(r)
	rec := &accessRecord{RequestID: requestID, Auth: "x402"}
	logger := log.WithFields(log.Fields{"request_id": requestID, "path": r.URL.Path})
	attempt := &paymentAttempt{logger: logger}
	defer emitAccess(r, rec)
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Access-Control-Expose-Headers", "PAYMENT-REQUIRED, PAYMENT-RESPONSE, Retry-After, X-Request-ID")
	w.Header().Set("X-Request-ID", requestID)
	w.Header().Set("Cache-Control", "no-store")
	finish := func(response paidResponse) {
		rec.Status = response.Status
		rec.Outcome = "payment_error"
		switch response.Status {
		case 200:
			rec.Outcome = "ok"
		case 429:
			rec.Outcome = "rate_limited"
		case 400:
			rec.Outcome = "bad_request"
		case 404:
			rec.Outcome = "not_found"
		}
		if response.Status == 402 && r.Header.Get("PAYMENT-SIGNATURE") == "" {
			rec.Outcome = "payment_required"
		}
		writePaidResponse(w, response)
	}
	// Verify (20s) + fetch (25s) + settle (30s) + persistence (5s), with margin.
	// Once ready to settle, use a separate deadline that survives disconnection.
	ctx, cancel := context.WithTimeout(context.WithValue(r.Context(), paymentAttemptKey{}, attempt), 90*time.Second)
	defer cancel()
	r = r.Clone(ctx)
	r.URL.Path = strings.TrimSuffix(r.URL.Path, "/")
	r.URL.RawPath = ""
	route := x402Route(r.URL.Path)
	if route == nil || r.Method != http.MethodGet {
		finish(paymentResponse(404, "Unsupported payment route"))
		return
	}
	if len(r.URL.RawQuery) > 4096 || len(r.Header.Get("PAYMENT-SIGNATURE")) > 16384 {
		finish(paymentResponse(400, "Request too large"))
		return
	}
	fingerprint := fmt.Sprintf("%x", sha256.Sum256([]byte(r.Method+" "+r.URL.Path+"?"+r.URL.Query().Encode())))
	originalURI := r.URL.RequestURI()
	r.Header.Set("X-Request-ID", requestID)
	if err := validatePaidQuery(r, route, time.Now()); err != nil {
		finish(paymentResponse(400, err.Error()))
		return
	}
	rateKey := fmt.Sprintf("rate:x402:%s:%s", clientIP(r), time.Now().UTC().Format("2006-01-02-15-04"))
	allowed, err := redis.NewScript(minuteRateLimitLuaScript).Run(ctx, g.store, []string{rateKey}, appConfig.publicRateLimit(), publicRateRetentionSeconds).Int64()
	if err != nil {
		logger.WithError(err).Error("x402: rate limiter unavailable")
		finish(paymentResponse(503, "Payment rate limiter unavailable"))
		return
	}
	if allowed == 0 {
		w.Header().Set("Retry-After", "60")
		finish(paymentResponse(429, "Rate limit exceeded"))
		return
	}
	signature := r.Header.Get("PAYMENT-SIGNATURE")
	retryKey := ""
	if signature != "" {
		decoded, err := base64.StdEncoding.DecodeString(signature)
		var payload interface{}
		if err != nil || json.Unmarshal(decoded, &payload) != nil {
			finish(paymentResponse(400, "Malformed payment header"))
			return
		}
		canonical, _ := json.Marshal(payload)
		retryKey = fmt.Sprintf("x402:attempt:%x", sha256.Sum256(canonical))
		// Look up completed proofs before verification: settled nonces cannot verify
		// again. The signature is a bearer secret authorizing replay for ten minutes;
		// keep it confidential over TLS. Unverified proofs never allocate entries here.
		if response, exists := g.replay(r, retryKey, fingerprint); exists {
			finish(response)
			return
		}
	}
	reqCtx := xhttp.HTTPRequestContext{Adapter: paymentAdapter{nethttp.NewNetHTTPAdapter(r), g.cfg.Origin + originalURI}, Path: r.URL.EscapedPath(), DecodedPath: r.URL.Path, Method: r.Method}
	result := g.server.ProcessHTTPRequest(ctx, reqCtx, nil)
	if result.Type != xhttp.ResultPaymentVerified || result.PaymentPayload == nil || result.PaymentRequirements == nil || retryKey == "" {
		if result.Type == xhttp.ResultPaymentError {
			if signature != "" {
				logger.Warn("x402: payment verification rejected")
			}
			finish(instructionResponse(result.Response))
		} else {
			logger.Error("x402: payment authorization unavailable")
			finish(paymentResponse(503, "Payment authorization unavailable"))
		}
		return
	}
	pending := paidResponse{Fingerprint: fingerprint, RequestID: requestID}
	data, _ := json.Marshal(pending)
	acquired, err := g.store.SetNX(ctx, retryKey, data, x402RetryTTL).Result()
	if err != nil {
		logger.WithError(err).Error("x402: retry reservation failed")
		finish(paymentResponse(503, "Payment retry store unavailable; no payment settled"))
		return
	}
	if !acquired {
		if response, exists := g.replay(r, retryKey, fingerprint); exists {
			finish(response)
		} else {
			finish(paymentResponse(503, "Payment retry state changed; no payment settled"))
		}
		return
	}
	response := g.fetch(r)
	if response.Status != http.StatusOK {
		// No settlement was attempted. Release this proof for a real retry after a
		// transient upstream error, even when the caller disconnected during fetch.
		if err := g.releaseAttempt(retryKey); err != nil {
			logger.WithError(err).Error("x402: unsettled reservation release failed")
			response = paymentResponse(503, "Payment retry reservation could not be released; no payment settled; re-sign is safe")
		}
		finish(response)
		return
	}
	settleCtx, settleCancel := context.WithTimeout(context.WithoutCancel(ctx), x402SettlementTimeout)
	settlement := g.server.ProcessSettlement(settleCtx, *result.PaymentPayload, *result.PaymentRequirements, nil, &xhttp.HTTPTransportContext{Request: &reqCtx, ResponseBody: response.Body, ResponseHeaders: response.Header}, result.DeclaredExtensions, result.BeforeHandlerSettlement, "")
	settleCancel()
	if !settlement.Success {
		if attempt.terminalRejection() {
			if err := g.releaseAttempt(retryKey); err != nil {
				logger.WithError(err).Error("x402: rejected payment reservation release failed")
			}
			// A stale reservation does not make a confirmed rejection uncertain.
			finish(instructionResponse(settlement.Response))
			return
		}
		logger.WithFields(log.Fields{"error_reason": safePaymentReason(settlement.ErrorReason), "transaction": attempt.transaction}).Error("x402: settlement uncertain; reconciliation required")
		response = uncertainPayment(502, requestID)
	}
	for k, v := range settlement.Headers {
		response.Header.Set(k, v)
	}
	response.Fingerprint, response.RequestID, response.BodyHash = fingerprint, requestID, bodyDigest(response.Body)
	// Persist the receipt only (no body); see paidResponse.
	if err := g.saveAttempt(retryKey, response); err != nil {
		logger.WithError(err).WithFields(log.Fields{"transaction": attempt.transaction, "error_reason": safePaymentReason(settlement.ErrorReason), "settled": settlement.Success, "body_sha256": response.BodyHash}).Error("x402: receipt not persisted; replay unavailable")
	}
	finish(response)
}

func uncertainPayment(status int, requestID string) paidResponse {
	return paymentResponse(status, fmt.Sprintf("Payment settlement or delivery is uncertain; contact support with request ID %s. Do not re-sign or authorize another payment.", requestID))
}

// replay serves a proof that already has a record. A settled receipt re-fetches
// the same request upstream (no payment work) and attaches the original
// settlement headers; the data is current, not a snapshot of the first response.
func (g *x402Gateway) replay(r *http.Request, key, fingerprint string) (paidResponse, bool) {
	ctx := r.Context()
	logger := paymentLogger(ctx)
	stored, err := g.store.Get(ctx, key).Bytes()
	if err == redis.Nil {
		return paidResponse{}, false
	}
	var previous paidResponse
	if err == nil {
		err = json.Unmarshal(stored, &previous)
	}
	if err != nil {
		logger.WithError(err).Error("x402: replay read failed")
		return paymentResponse(503, "Payment retry state unavailable"), true
	}
	if previous.Fingerprint != fingerprint {
		return paymentResponse(409, "Payment already used for a different request; do not re-sign"), true
	}
	if previous.Status == 0 {
		return paymentResponse(409, fmt.Sprintf("Payment is processing or uncertain; contact support with request ID %s if unresolved. Do not re-sign or authorize another payment.", previous.RequestID)), true
	}
	var response paidResponse
	switch {
	case previous.Status != http.StatusOK:
		// Uncertain settlement: the stored status and receipt stand; no fetch.
		response = uncertainPayment(previous.Status, previous.RequestID)
	default:
		response = g.fetch(r)
		if response.Status != http.StatusOK {
			logger.WithFields(log.Fields{"original_request_id": previous.RequestID, "upstream_status": response.Status}).Error("x402: settled replay fetch failed")
			response = paymentResponse(502, fmt.Sprintf("Payment settled but the data could not be fetched; retry the same request and proof without re-signing. Contact support with request ID %s if this persists.", previous.RequestID))
		}
	}
	// The original receipt accompanies every replay outcome, including a failed fetch.
	for k, v := range previous.Header {
		if k != "Content-Type" {
			response.Header[k] = v
		}
	}
	response.Fingerprint, response.RequestID, response.BodyHash = previous.Fingerprint, previous.RequestID, previous.BodyHash
	return response, true
}

func (g *x402Gateway) saveAttempt(key string, response paidResponse) error {
	data, err := json.Marshal(response)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	return g.store.Set(ctx, key, data, x402RetryTTL).Err()
}

func (g *x402Gateway) releaseAttempt(key string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	return g.store.Del(ctx, key).Err()
}

func (g *x402Gateway) fetch(r *http.Request) paidResponse {
	logger := paymentLogger(r.Context())
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, targetAPI+r.URL.RequestURI(), nil)
	if err != nil {
		logger.WithError(err).Error("x402: upstream request construction failed")
		return paymentResponse(502, "Upstream request failed; no payment settled")
	}
	// Only controlled headers cross this boundary. No payment signatures, cookies,
	// caller-supplied identities, or API keys are forwarded to the private API.
	req.Header.Set("Accept", "application/json")
	req.Header.Set("X-Real-IP", clientIP(r))
	req.Header.Set("X-Request-ID", resolveRequestID(r))
	resp, err := g.upstream.Do(req)
	if err != nil {
		logger.WithError(err).Error("x402: upstream transport failed")
		return paymentResponse(502, "Upstream unavailable; no payment settled")
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, x402MaxResponse+1))
	if err != nil || len(body) > x402MaxResponse {
		logger.WithError(err).WithField("response_bytes", len(body)).Error("x402: upstream response incomplete or too large")
		return paymentResponse(502, "Upstream response incomplete or too large; no payment settled")
	}
	if resp.StatusCode != 200 {
		logger.WithField("upstream_status", resp.StatusCode).Warn("x402: upstream rejected request")
		status := resp.StatusCode
		if status < 400 {
			status = 502
		}
		return paymentResponse(status, "Upstream request failed; no payment settled")
	}
	if !json.Valid(body) {
		logger.Error("x402: invalid upstream JSON")
		return paymentResponse(502, "Invalid upstream JSON; no payment settled")
	}
	return paidResponse{Status: 200, Header: http.Header{"Content-Type": []string{"application/json"}}, Body: body}
}
