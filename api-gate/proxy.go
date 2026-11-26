package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"github.com/redis/go-redis/v9"
	log "github.com/sirupsen/logrus"
)

var proxyClient = &http.Client{
	Transport: &http.Transport{
		DialContext: (&net.Dialer{
			Timeout:   5 * time.Second,
			KeepAlive: 30 * time.Second,
		}).DialContext,
		MaxIdleConns:        100,
		MaxIdleConnsPerHost: 50,
		IdleConnTimeout:     90 * time.Second,
	},
	// Under Cloudflare's 60s and above the API's own request deadline
	// (REQUEST_DEADLINE_SECONDS, 55), so a slow but valid query can finish and the
	// API's 504 reaches the caller before this fires. Keep the three ordered.
	Timeout: 58 * time.Second,
}

// statusClientClosedRequest is logged when the caller left before the upstream
// answered. There is nobody to respond to, and it is not an upstream failure.
const statusClientClosedRequest = 499

// outcomeForStatus is the access-log outcome of a forwarded request.
func outcomeForStatus(status int) string {
	switch {
	case status == statusClientClosedRequest:
		return "client_closed"
	case status >= 500:
		return "upstream_error"
	default:
		return "ok"
	}
}

// isTimeout reports whether err is a deadline or network timeout.
func isTimeout(err error) bool {
	var netErr net.Error
	return errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &netErr) && netErr.Timeout())
}

var lookupAPIKey = verifyAndGetAPIKey

// Lua script for atomic rate limiting check and increment (per minute)
const minuteRateLimitLuaScript = `
local key = KEYS[1]
local limit = tonumber(ARGV[1])
local expiry = tonumber(ARGV[2])
local current = tonumber(redis.call('get', key) or "0")
if current >= limit then
  return 0
else
  redis.call('incr', key)
  if current == 0 then
    redis.call('expire', key, expiry)  -- Set TTL based on desired retention
  end
  return 1
end
`

// Lua script for atomic monthly quota check and increment
const checkMonthlyQuotaLuaScript = `
local key = KEYS[1]
local limit = tonumber(ARGV[1])
local expiry = tonumber(ARGV[2])
local current = tonumber(redis.call('get', key) or "0")
if limit > 0 and current >= limit then
  return 0
else
  redis.call('incr', key)
  if current == 0 then
    redis.call('expire', key, expiry) -- Set TTL based on desired retention
  end
  return 1
end
`

// limitDateRangeForFreeTier limits the date range for free tier users
// It ensures that free tier users cannot access data older than the specified days
func limitDateRangeForFreeTier(queryParams url.Values, apiKeyData APIKey, now time.Time, maxDaysHistory int) url.Values {
	// Quick check - if no date parameters are present, return immediately
	if queryParams.Get("start") == "" && queryParams.Get("end") == "" {
		return queryParams
	}

	// Calculate limit date
	limitDate := now.AddDate(0, 0, -maxDaysHistory)

	// Parse date from string, supporting both timestamp and date formats
	parseDate := func(dateStr string) (time.Time, error) {
		// Check if it's a Unix timestamp (all digits)
		isTimestamp := true
		for _, c := range dateStr {
			if c < '0' || c > '9' {
				isTimestamp = false
				break
			}
		}

		if isTimestamp {
			// Parse as Unix timestamp (seconds or milliseconds)
			timestamp, err := strconv.ParseInt(dateStr, 10, 64)
			if err == nil {
				// Determine if it's seconds or milliseconds based on length
				if len(dateStr) <= 10 {
					return time.Unix(timestamp, 0), nil // Seconds
				} else {
					return time.Unix(timestamp/1000, (timestamp%1000)*1000000), nil // Milliseconds
				}
			}
			return time.Time{}, err
		}

		// URL decode if needed
		if decodedStr, err := url.QueryUnescape(dateStr); err == nil {
			dateStr = decodedStr
		}

		// Try common date formats
		formats := []string{
			"2006-01-02 15:04:05Z", // Format with space and Z
			"2006-01-02 15:04:05",  // Format with space
			"2006-01-02T15:04:05Z", // ISO8601 with Z
			"2006-01-02T15:04:05",  // ISO8601 basic
			"2006-01-02+15:04",     // URL format
			"2006-01-02",           // Date only
		}

		for _, format := range formats {
			if t, err := time.Parse(format, dateStr); err == nil {
				return t, nil
			}
		}

		return time.Time{}, fmt.Errorf("failed to parse date: %s", dateStr)
	}

	// Determine timestamp format (seconds or milliseconds)
	isTimestamp, isSeconds := false, false
	for _, param := range []string{"start", "end"} {
		if val := queryParams.Get(param); val != "" {
			isDigits := true
			for _, c := range val {
				if c < '0' || c > '9' {
					isDigits = false
					break
				}
			}
			if isDigits {
				isTimestamp = true
				if len(val) <= 10 {
					isSeconds = true
				}
			}
		}
	}

	// Format time based on detected format
	formatTime := func(t time.Time) string {
		if isTimestamp {
			if isSeconds {
				return strconv.FormatInt(t.Unix(), 10) // Seconds
			}
			return strconv.FormatInt(t.UnixNano()/1000000, 10) // Milliseconds
		}
		return t.UTC().Format(time.RFC3339) // ISO format
	}

	// Process start parameter if present
	if startStr := queryParams.Get("start"); startStr != "" {
		if date, err := parseDate(startStr); err == nil && date.Before(limitDate) {
			queryParams.Set("start", formatTime(limitDate))
			log.WithFields(log.Fields{
				"key_id":         apiKeyData.KeyID,
				"original_start": startStr,
				"limited_start":  queryParams.Get("start"),
			}).Info("Limiting start date range for free tier")
		}
	}

	// If only end parameter is present, add a start parameter
	if endStr := queryParams.Get("end"); endStr != "" && queryParams.Get("start") == "" {
		// Add start parameter with limit date
		startValue := formatTime(limitDate)
		queryParams.Set("start", startValue)

		log.WithFields(log.Fields{
			"key_id":       apiKeyData.KeyID,
			"added_start":  startValue,
			"for_end_date": endStr,
		}).Info("Adding start date for free tier with only end date specified")

		// Also check if end date needs limiting
		if date, err := parseDate(endStr); err == nil && date.Before(limitDate) {
			queryParams.Set("end", formatTime(limitDate))
			log.WithFields(log.Fields{
				"key_id":       apiKeyData.KeyID,
				"original_end": endStr,
				"limited_end":  queryParams.Get("end"),
			}).Info("Limiting end date range for free tier")
		}
	}

	return queryParams
}

// setCORSHeaders sets CORS headers for actual requests
func setCORSHeaders(w http.ResponseWriter, origin string, allowedOrigins []string) bool {
	if origin == "" {
		return true // No origin header, not a browser request
	}

	// Check if the origin is allowed (no wildcards supported)
	for _, allowedOrigin := range allowedOrigins {
		if allowedOrigin == origin {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Access-Control-Allow-Credentials", "true")
			w.Header().Set("Vary", "Origin")
			return true
		}
	}

	return false // Origin not allowed
}

// proxyHandler is the main handler that processes incoming API requests
// It performs:
// 1. API key validation
// 2. CORS origin validation and header handling
// 3. Rate limiting (per minute)
// 4. Monthly quota enforcement
// 5. Request forwarding to the target API
// 6. Usage tracking for analytics
func proxyHandler(w http.ResponseWriter, r *http.Request) {
	ctx := context.Background()

	// Handle CORS preflight requests (OPTIONS method) BEFORE API key validation
	// Preflight requests don't include custom headers like X-API-Key
	// We allow all origins in preflight and validate on the actual request
	if r.Method == "OPTIONS" {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, X-API-Key, PAYMENT-SIGNATURE")
		w.Header().Set("Access-Control-Allow-Credentials", "true")
		w.Header().Set("Access-Control-Max-Age", "86400") // 24 hours
		w.WriteHeader(http.StatusOK)
		return
	}

	requestID := resolveRequestID(r)

	// Extract API key from header (for non-OPTIONS requests). Keyless GETs
	// on the public allowlist take the anonymous path; everything else
	// without a key is rejected as before.
	apiKey := r.Header.Get("X-API-Key")
	if apiKey == "" {
		if r.Method == http.MethodGet && isPublicPath(r.URL.Path) {
			publicProxyHandler(ctx, w, r, requestID)
			return
		}
		if paidGateway != nil && r.Method == http.MethodGet && x402Route(r.URL.Path) != nil {
			paidGateway.ServeHTTP(w, r)
			return
		}
		rec := &accessRecord{RequestID: requestID, Auth: "none", Status: http.StatusUnauthorized, Outcome: "missing_key"}
		emitAccess(r, rec)
		http.Error(w, "API key required", http.StatusUnauthorized)
		return
	}

	rec := &accessRecord{RequestID: requestID, Auth: "keyed"}
	defer emitAccess(r, rec)

	// Verify and retrieve API key data using secure hash verification
	apiKeyData, valid, err := lookupAPIKey(ctx, apiKey)
	if err != nil {
		log.WithError(err).WithFields(log.Fields{
			"request_id": requestID,
			"path":       r.URL.Path,
		}).Error("Failed to verify API key")
		rec.Status = http.StatusForbidden
		rec.Outcome = "key_lookup_error"
		http.Error(w, "Invalid Key", http.StatusForbidden)
		return
	}

	// Invalid or inactive key
	if !valid {
		rec.Status = http.StatusForbidden
		rec.Outcome = "invalid_key"
		http.Error(w, "Invalid API key", http.StatusForbidden)
		return
	}

	rec.KeyID = apiKeyData.KeyID
	rec.Tier = apiKeyData.Tier

	// For actual requests, validate origin and set CORS headers
	origin := r.Header.Get("Origin")
	if origin != "" {
		// This is a browser request with an origin header
		if len(apiKeyData.AllowedOrigins) > 0 {
			// CORS origins are configured for this API key, validate the origin
			if !setCORSHeaders(w, origin, apiKeyData.AllowedOrigins) {
				rec.Status = http.StatusForbidden
				rec.Outcome = "cors_denied"
				http.Error(w, "CORS origin not allowed", http.StatusForbidden)
				return
			}
		}
		// If no CORS origins configured, allow any browser request
		// (the API key is already validated at this point)
	}
	// If no origin header, this is a server-to-server request, allow it

	now := time.Now().UTC()

	// Check if the API key has expired
	if !apiKeyData.ExpiryDate.IsZero() && now.After(apiKeyData.ExpiryDate) {
		rec.Status = http.StatusForbidden
		rec.Outcome = "expired"
		http.Error(w, "API key has expired", http.StatusForbidden)
		return
	}

	// === Per-Minute Rate Limiting ===
	// Use the key ID for rate limiting, not the raw API key
	minute := now.Format("2006-01-02-15-04")
	rateKey := fmt.Sprintf("rate:%s:%s", apiKeyData.KeyID, minute)

	// Retention period: 24 hours (in seconds) for minute-level data
	// Since we have daily stats, we don't need long retention here
	minuteRetention := 24 * 60 * 60

	// Check if rate limit is exceeded
	script := redis.NewScript(minuteRateLimitLuaScript)
	var allowed int64
	allowed, err = script.Run(ctx, client, []string{rateKey}, apiKeyData.RateLimit, minuteRetention).Int64()
	if err != nil {
		log.WithError(err).WithFields(log.Fields{
			"request_id": requestID,
			"key_id":     apiKeyData.KeyID,
			"path":       r.URL.Path,
		}).Error("Failed to check rate limit")
		// Fail closed, but as a server fault: the caller did not exceed anything.
		rec.Status = http.StatusServiceUnavailable
		rec.Outcome = "upstream_error"
		w.Header().Set("Retry-After", "5")
		http.Error(w, "Rate limiter unavailable", http.StatusServiceUnavailable)
		return
	}

	if allowed == 0 {
		rec.Status = http.StatusTooManyRequests
		rec.Outcome = "rate_limited"
		w.Header().Set("Retry-After", "60")
		http.Error(w, "Rate limit exceeded", http.StatusTooManyRequests)
		return
	}

	// === Monthly Quota Checking ===
	if apiKeyData.MonthlyQuota > 0 {
		now := time.Now().UTC()

		month := billingCycleStart(apiKeyData.KeyCreatedAt, now).Format("2006-01-02")

		// Retention: 1 year for analytics
		retentionPeriod := 365 * 24 * 60 * 60

		monthQuotaKey := fmt.Sprintf("usage_month:%s:%s", apiKeyData.KeyID, month)

		monthlyScript := redis.NewScript(checkMonthlyQuotaLuaScript)
		allowed, err := monthlyScript.Run(ctx, client, []string{monthQuotaKey},
			apiKeyData.MonthlyQuota, retentionPeriod).Int64()
		if err != nil {
			log.WithError(err).WithFields(log.Fields{
				"request_id": requestID,
				"key_id":     apiKeyData.KeyID,
				"path":       r.URL.Path,
			}).Error("Failed to check monthly quota")
			rec.Status = http.StatusServiceUnavailable
			rec.Outcome = "upstream_error"
			w.Header().Set("Retry-After", "5")
			http.Error(w, "Quota check unavailable", http.StatusServiceUnavailable)
			return
		}

		if allowed == 0 {
			rec.Status = http.StatusForbidden
			rec.Outcome = "quota_exceeded"
			http.Error(w, "Monthly API call quota exceeded", http.StatusForbidden)
			return
		}
	}

	// === Modify/Restrict request for free tier users ===
	if apiKeyData.Tier == "free" {
		// Block disallowed endpoints for free tier. Public paths are exempt:
		// the blocklist strips namespaces, so "/subnets/ohlc" would
		// otherwise deny a free key what an anonymous caller gets for free.
		if isBlockedForFree(r.URL.Path) && !isPublicPath(r.URL.Path) {
			rec.Status = http.StatusForbidden
			rec.Outcome = "free_tier_blocked"
			http.Error(w, "Endpoint not available on free tier", http.StatusForbidden)
			return
		}

		// Parse the existing query parameters
		queryParams := r.URL.Query()

		// Apply date range limitations for free tier users (2 days history max)
		queryParams = limitDateRangeForFreeTier(queryParams, apiKeyData, now, 2)

		// Update the URL with the modified query parameters
		r.URL.RawQuery = queryParams.Encode()
	}

	// === Forward Request to Target API ===
	status := forwardRequest(w, r, apiKeyData.KeyID, requestID, func() { trackKeyUsage(ctx, apiKeyData.KeyID, now) })
	rec.Status = status
	rec.Outcome = outcomeForStatus(status)
}

// remoteHost returns the address of the peer that opened the connection.
func remoteHost(r *http.Request) string {
	if host, _, err := net.SplitHostPort(r.RemoteAddr); err == nil {
		return host
	}
	return r.RemoteAddr
}

// forwardRequest sends an already-authorised request to the target API and
// streams the response back. keyID is empty for anonymous public requests;
// onSuccess runs after a 2xx response (usage tracking).
func forwardRequest(w http.ResponseWriter, r *http.Request, keyID, requestID string, onSuccess func()) int {
	targetURL := targetAPI + r.URL.Path
	if r.URL.RawQuery != "" {
		targetURL += "?" + r.URL.RawQuery
	}
	req, err := http.NewRequestWithContext(r.Context(), r.Method, targetURL, r.Body)
	if err != nil {
		http.Error(w, "Failed to create request", http.StatusInternalServerError)
		return http.StatusInternalServerError
	}

	// Resolve the client before touching the headers: req.Header aliases
	// r.Header, and clientIP may read X-Real-IP / CF-Connecting-IP.
	resolvedClientIP := clientIP(r)

	// Copy all headers except the API key
	req.Header = r.Header
	req.Header.Del("X-API-Key")

	// Strip client-supplied forwarding and identity headers so the backend
	// only trusts values this gateway sets: the backend rate-limits on
	// X-Key-ID, on the last X-Forwarded-For entry (the connection peer,
	// appended here) and, for public routes, on X-Real-IP (the client
	// resolved via CLIENT_IP_SOURCE).
	req.Header.Del("X-Real-IP")
	req.Header.Del("X-Forwarded-Host")
	req.Header.Del("X-Key-ID")
	req.Header.Del("X-Request-ID")
	peerIP := remoteHost(r)
	if prior := req.Header.Get("X-Forwarded-For"); prior != "" {
		req.Header.Set("X-Forwarded-For", prior+", "+peerIP)
	} else {
		req.Header.Set("X-Forwarded-For", peerIP)
	}
	req.Header.Set("X-Real-IP", resolvedClientIP)
	if keyID != "" {
		req.Header.Set("X-Key-ID", keyID)
	}
	if requestID != "" {
		req.Header.Set("X-Request-ID", requestID)
	}

	resp, err := proxyClient.Do(req)
	if err != nil {
		fields := log.Fields{
			"request_id": requestID,
			"key_id":     keyID,
			"path":       r.URL.Path,
		}
		// The request context ends when the caller disconnects, which frees the
		// upstream request instead of holding it for the full timeout.
		if r.Context().Err() != nil {
			log.WithFields(fields).Info("Client closed the request before the upstream answered")
			return statusClientClosedRequest
		}
		status := http.StatusBadGateway
		if isTimeout(err) {
			status = http.StatusGatewayTimeout
		}
		http.Error(w, "Failed to forward request", status)
		log.WithError(err).WithFields(fields).Error("Failed to forward request")
		return status
	}
	defer resp.Body.Close()

	// === Track Usage for Analytics ===
	// Only track successful requests
	if resp.StatusCode >= 200 && resp.StatusCode < 300 && onSuccess != nil {
		onSuccess()
	}

	// === Send Response Back to Client ===
	// Copy all headers from the target API response, except CORS headers
	// We already set CORS headers based on the API key's allowed origins
	for k, v := range resp.Header {
		// Skip CORS headers - we set these based on API key configuration
		if k == "Access-Control-Allow-Origin" ||
			k == "Access-Control-Allow-Methods" ||
			k == "Access-Control-Allow-Headers" ||
			k == "Access-Control-Allow-Credentials" ||
			k == "Access-Control-Max-Age" ||
			k == "Access-Control-Expose-Headers" {
			continue
		}
		w.Header()[k] = v
	}

	w.WriteHeader(resp.StatusCode)
	io.Copy(w, resp.Body)
	return resp.StatusCode
}

// trackKeyUsage records a successful keyed request for the admin statistics.
func trackKeyUsage(ctx context.Context, keyID string, now time.Time) {
	// Track total requests by KeyID
	totalKey := fmt.Sprintf("usage_total:%s", keyID)
	if err := client.Incr(ctx, totalKey).Err(); err != nil {
		log.WithError(err).Error("Failed to increment total usage")
	}

	// Track daily usage for analytics
	day := now.Format("2006-01-02")
	dayKey := fmt.Sprintf("usage_day:%s:%s", keyID, day)
	if err := client.Incr(ctx, dayKey).Err(); err != nil {
		log.WithError(err).Error("Failed to increment daily usage")
	}
	// Set 90-day retention for daily stats
	client.Expire(ctx, dayKey, 90*24*time.Hour)
}

// Retention for the per-IP minute counters on public paths. Two minutes
// covers the live window; anything longer would keep a key per client IP
// per minute for no purpose.
const publicRateRetentionSeconds = 2 * 60

// publicProxyHandler serves a keyless GET on a public path: open CORS,
// per-IP per-minute rate limit, then plain forwarding without a key
// identity. Tier restrictions (free-tier date clamping) do not apply; the
// public endpoints bound their own ranges.
func publicProxyHandler(ctx context.Context, w http.ResponseWriter, r *http.Request, requestID string) {
	rec := &accessRecord{RequestID: requestID, Auth: "public"}
	defer emitAccess(r, rec)

	// Any browser origin (the wallet extension, any site) may read these;
	// there is no key to scope origins to and no credentials are involved.
	if r.Header.Get("Origin") != "" {
		w.Header().Set("Access-Control-Allow-Origin", "*")
	}

	now := time.Now().UTC()
	ip := clientIP(r)
	rateKey := fmt.Sprintf("rate:public:%s:%s", ip, now.Format("2006-01-02-15-04"))
	script := redis.NewScript(minuteRateLimitLuaScript)
	allowed, err := script.Run(ctx, client, []string{rateKey}, appConfig.publicRateLimit(), publicRateRetentionSeconds).Int64()
	if err != nil {
		// Fail closed, as the keyed path does, and report it as a 503.
		log.WithError(err).WithFields(log.Fields{
			"request_id": requestID,
			"path":       r.URL.Path,
		}).Error("Failed to check public rate limit")
		rec.Status = http.StatusServiceUnavailable
		rec.Outcome = "upstream_error"
		w.Header().Set("Retry-After", "5")
		http.Error(w, "Rate limiter unavailable", http.StatusServiceUnavailable)
		return
	}
	if allowed == 0 {
		rec.Status = http.StatusTooManyRequests
		rec.Outcome = "rate_limited"
		w.Header().Set("Retry-After", "60")
		http.Error(w, "Rate limit exceeded", http.StatusTooManyRequests)
		return
	}

	status := forwardRequest(w, r, "", requestID, func() {
		// Daily count of anonymous requests, so public traffic stays visible
		// next to keyed usage without pretending to be a key.
		dayKey := fmt.Sprintf("usage_day:public:%s", now.Format("2006-01-02"))
		if err := client.Incr(ctx, dayKey).Err(); err != nil {
			log.WithError(err).WithFields(log.Fields{
				"request_id": requestID,
				"path":       r.URL.Path,
			}).Error("Failed to increment public daily usage")
		}
		client.Expire(ctx, dayKey, 90*24*time.Hour)
	})
	rec.Status = status
	rec.Outcome = outcomeForStatus(status)
}
