package main

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strconv"
	"time"

	redis "github.com/redis/go-redis/v9"
)

// Matches TIER_PRESETS in static/admin.js. Used when rate/quota are unset.
type tierPreset struct {
	RateLimit    int
	MonthlyQuota int64
}

var defaultTierPresets = map[string]tierPreset{
	"free":     {RateLimit: 10, MonthlyQuota: 15000},
	"standard": {RateLimit: 75, MonthlyQuota: 75000},
	"premium":  {RateLimit: 300, MonthlyQuota: 600000},
}

func presetForTier(tier string) tierPreset {
	if p, ok := defaultTierPresets[tier]; ok {
		return p
	}
	return defaultTierPresets["free"]
}

// keyPrefixLen is the number of leading hex characters used as the Redis lookup index.
// 8 hex chars = 32 bits of entropy, sufficient to uniquely identify a key among thousands.
const keyPrefixLen = 8

// keyPrefix returns the first keyPrefixLen characters of a raw API key string.
func keyPrefix(rawKey string) string {
	if len(rawKey) < keyPrefixLen {
		return rawKey
	}
	return rawKey[:keyPrefixLen]
}

// prefixRedisKey returns the Redis key name for a given raw-key prefix.
func prefixRedisKey(prefix string) string {
	return "key_prefix:" + prefix
}

// findPrefixForKeyID scans key_prefix:* entries to find the prefix that maps to
// the given keyID. Used during key regeneration to clean up the old prefix index.
// Returns an empty string (no error) when no matching prefix is found.
func findPrefixForKeyID(ctx context.Context, keyID string) (string, error) {
	var cursor uint64
	for {
		keys, next, err := client.Scan(ctx, cursor, "key_prefix:*", 100).Result()
		if err != nil {
			return "", err
		}
		for _, k := range keys {
			val, err := client.Get(ctx, k).Result()
			if err == nil && val == keyID {
				// Strip the "key_prefix:" prefix to get the raw prefix string
				return k[len("key_prefix:"):], nil
			}
		}
		cursor = next
		if cursor == 0 {
			break
		}
	}
	return "", nil
}

// parseCounter reads a counter out of an MGET result element. Absent keys come
// back as nil and are reported as missing rather than zero.
func parseCounter(value interface{}) (int64, bool) {
	s, ok := value.(string)
	if !ok {
		return 0, false
	}
	n, err := strconv.ParseInt(s, 10, 64)
	if err != nil {
		return 0, false
	}
	return n, true
}

// scanKeys collects every key matching pattern with a cursor scan.
func scanKeys(ctx context.Context, pattern string) ([]string, error) {
	var out []string
	var cursor uint64
	for {
		keys, next, err := client.Scan(ctx, cursor, pattern, 500).Result()
		if err != nil {
			return nil, err
		}
		out = append(out, keys...)
		cursor = next
		if cursor == 0 {
			return out, nil
		}
	}
}

// Helper function to get all API keys
func getAllAPIKeys(ctx context.Context) ([]APIKey, error) {
	names, err := scanKeys(ctx, "api_key:*")
	if err != nil {
		return nil, err
	}
	if len(names) == 0 {
		return nil, nil
	}

	values, err := client.MGet(ctx, names...).Result()
	if err != nil {
		return nil, err
	}

	apiKeys := make([]APIKey, 0, len(values))
	for _, value := range values {
		data, ok := value.(string)
		if !ok {
			continue
		}
		var apiKey APIKey
		if json.Unmarshal([]byte(data), &apiKey) != nil {
			continue
		}
		apiKeys = append(apiKeys, apiKey)
	}
	return apiKeys, nil
}

// Helper function to create a new API key with secure hashing
func createAPIKey(ctx context.Context, input KeyInput) (APIKey, error) {
	// Generate a secure key and salt
	key, salt, err := generateAPIKey()
	if err != nil {
		return APIKey{}, fmt.Errorf("failed to generate API key: %w", err)
	}

	// Hash the key
	keyHash, err := hashAPIKey(key, salt)
	if err != nil {
		return APIKey{}, fmt.Errorf("failed to hash API key: %w", err)
	}

	keyID := "key_" + hex.EncodeToString(salt[:6]) // Create a short identifier using part of the salt

	preset := presetForTier(input.Tier)
	rateLimit := preset.RateLimit
	if input.RateLimit > 0 {
		rateLimit = input.RateLimit
	}

	monthlyQuota := preset.MonthlyQuota
	if input.MonthlyQuota > 0 {
		monthlyQuota = input.MonthlyQuota
	}

	// Set expiry date for paid keys (non-free tier)
	var expiryDate time.Time
	if input.Tier != "" && input.Tier != "free" {
		expiryDate = time.Now().UTC().AddDate(0, input.Months, 0)
	}

	// Initialize allowed origins with empty slice if not provided
	allowedOrigins := input.AllowedOrigins
	if allowedOrigins == nil {
		allowedOrigins = []string{}
	}

	apiKey := APIKey{
		Key:            key,                      // Only returned to client once
		KeyID:          keyID,                    // Identifier stored in Redis
		KeyHash:        keyHash,                  // Hashed key stored in Redis
		KeySalt:        hex.EncodeToString(salt), // Salt stored in Redis
		KeyCreatedAt:   time.Now().UTC(),         // Creation timestamp
		Status:         "active",
		RateLimit:      rateLimit,
		MonthlyQuota:   monthlyQuota,
		ExpiryDate:     expiryDate,
		Tier:           input.Tier,
		AllowedOrigins: allowedOrigins, // Ensure we always have a slice, never nil
	}

	if input.Name != "" {
		apiKey.Name = input.Name
	}
	if input.Email != "" {
		apiKey.Email = input.Email
	}

	// Create a copy of the API key without the raw key for storage
	storageAPIKey := apiKey
	storageAPIKey.Key = "" // Never store the raw key in the database

	data, _ := json.Marshal(storageAPIKey)

	// Always store keys permanently in Redis (no expiration)
	// This is to ensure we can track which keys have been claimed
	err = client.Set(ctx, "api_key:"+keyID, data, 0).Err()
	if err != nil {
		return APIKey{}, err
	}

	// Store prefix index for O(1) lookup during verification.
	// key_prefix:{first8chars} -> keyID, no expiry (same lifetime as the key itself).
	client.Set(ctx, prefixRedisKey(keyPrefix(key)), keyID, 0)

	// Return the full key only during creation - subsequent retrievals omit the raw key
	return apiKey, nil
}

// Helper function to get a single API key by ID
func getAPIKey(ctx context.Context, keyID string) (APIKey, error) {
	keyData, err := client.Get(ctx, "api_key:"+keyID).Result()
	if err == redis.Nil {
		return APIKey{}, fmt.Errorf("key not found")
	} else if err != nil {
		return APIKey{}, err
	}

	var apiKey APIKey
	json.Unmarshal([]byte(keyData), &apiKey)

	// Never return the raw key after initial creation
	apiKey.Key = ""

	// Ensure AllowedOrigins is never nil
	if apiKey.AllowedOrigins == nil {
		apiKey.AllowedOrigins = []string{}
	}

	return apiKey, nil
}

// verifyAndGetAPIKey validates a raw API key and returns the associated key data.
//
// Lookup order:
//  1. In-memory cache (no Redis, no Argon2)
//  2. Prefix index: GET key_prefix:{first8chars} → keyID → single Argon2 verify
//  3. Fallback full scan (legacy keys without a prefix index) + lazy backfill
//
// The fallback ensures zero-downtime rollout: existing keys still work and
// write their own prefix index on first successful verification.
func verifyAndGetAPIKey(ctx context.Context, providedKey string) (APIKey, bool, error) {
	// 1. In-memory cache — fastest path, no Redis round-trip needed
	if keyID, found := checkKeyCache(providedKey); found {
		apiKey, err := getAPIKey(ctx, keyID)
		if err == nil && apiKey.Status == "active" {
			return apiKey, true, nil
		}
		// Key was deactivated or deleted after being cached — drop the stale
		// entry and fall through to full verification, which enforces status.
		invalidateKeyCache(providedKey)
	}

	prefix := keyPrefix(providedKey)

	// 2. Prefix index lookup — O(1) Redis GET + single Argon2 call
	if keyID, err := client.Get(ctx, prefixRedisKey(prefix)).Result(); err == nil && keyID != "" {
		apiKey, err := getAPIKey(ctx, keyID)
		if err == nil && apiKey.Status == "active" {
			salt, saltErr := hex.DecodeString(apiKey.KeySalt)
			if saltErr == nil {
				if isValid, _ := verifyAPIKey(providedKey, apiKey.KeyHash, salt); isValid {
					cacheKey(providedKey, apiKey.KeyID)
					apiKey.Key = ""
					if apiKey.AllowedOrigins == nil {
						apiKey.AllowedOrigins = []string{}
					}
					return apiKey, true, nil
				}
			}
		}
		// Prefix index pointed to a key that no longer matches (e.g. regenerated).
		// Fall through to the full scan which will also backfill a fresh index.
	}

	// 3. Fallback: full scan for keys that pre-date the prefix index.
	// On a match, the prefix index is written ("lazy backfill") so subsequent
	// requests for this key bypass the scan entirely.
	keys, err := client.Keys(ctx, "api_key:*").Result()
	if err != nil {
		return APIKey{}, false, err
	}

	for _, keyRedisKey := range keys {
		data, err := client.Get(ctx, keyRedisKey).Result()
		if err != nil {
			continue
		}

		var apiKey APIKey
		if err := json.Unmarshal([]byte(data), &apiKey); err != nil {
			continue
		}

		if apiKey.Status != "active" {
			continue
		}

		salt, err := hex.DecodeString(apiKey.KeySalt)
		if err != nil {
			continue
		}

		isValid, err := verifyAPIKey(providedKey, apiKey.KeyHash, salt)
		if err != nil {
			continue
		}

		if isValid {
			// Lazy backfill: write prefix index so next request skips the scan
			client.Set(ctx, prefixRedisKey(prefix), apiKey.KeyID, 0)
			cacheKey(providedKey, apiKey.KeyID)
			apiKey.Key = ""
			if apiKey.AllowedOrigins == nil {
				apiKey.AllowedOrigins = []string{}
			}
			return apiKey, true, nil
		}
	}

	return APIKey{}, false, nil
}

// Helper function to update an API key
func updateAPIKey(ctx context.Context, key string, input APIKey) error {
	existingKey, err := getAPIKey(ctx, key)
	if err != nil {
		return err
	}

	// Preserve created time if not specified in input
	if input.KeyCreatedAt.IsZero() {
		input.KeyCreatedAt = existingKey.KeyCreatedAt
	}

	// Update fields only if they're provided
	if input.Status != "" {
		existingKey.Status = input.Status
	}
	if input.RateLimit > 0 {
		existingKey.RateLimit = input.RateLimit
	}
	existingKey.MonthlyQuota = input.MonthlyQuota

	// Update expiry date - explicitly check if it's being modified
	// A zero expiry time means "no expiry"
	if !input.ExpiryDate.Equal(existingKey.ExpiryDate) {
		existingKey.ExpiryDate = input.ExpiryDate
	}

	if input.Tier != "" {
		existingKey.Tier = input.Tier
	}

	// Always update these fields (can be empty)
	existingKey.Name = input.Name
	existingKey.Email = input.Email

	// Always preserve the key creation time
	existingKey.KeyCreatedAt = input.KeyCreatedAt

	data, _ := json.Marshal(existingKey)
	return client.Set(ctx, "api_key:"+key, data, 0).Err()
}

// Helper function to get API key with pending plan changes
func getAPIKeyWithPendingChanges(ctx context.Context, keyID string) (APIKey, error) {
	apiKey, err := getAPIKey(ctx, keyID)
	if err != nil {
		return APIKey{}, err
	}

	// Load all pending plan changes from a list
	listKey := "pending_plan_changes:" + keyID
	entries, err := client.LRange(ctx, listKey, 0, -1).Result()
	if err != nil && err != redis.Nil {
		apiKey.NextBillingCycle = calculateNextBillingCycle(apiKey.KeyCreatedAt)
		return apiKey, nil
	}

	apiKey.PendingPlanChanges = nil
	earliest := time.Time{}
	for _, raw := range entries {
		var ch PendingPlanChange
		if err := json.Unmarshal([]byte(raw), &ch); err != nil {
			continue
		}
		apiKey.PendingPlanChanges = append(apiKey.PendingPlanChanges, ch)
		if earliest.IsZero() || ch.EffectiveDate.Before(earliest) {
			earliest = ch.EffectiveDate
		}
	}

	if earliest.IsZero() {
		// For paid plans, expiry is always set
		apiKey.NextBillingCycle = apiKey.ExpiryDate
	} else {
		apiKey.NextBillingCycle = earliest
	}
	return apiKey, nil
}

// Helper function to calculate next billing cycle
func calculateNextBillingCycle(keyCreatedAt time.Time) time.Time {
	return billingCycleStart(keyCreatedAt, time.Now().UTC()).AddDate(0, 1, 0)
}

// Helper function to schedule a plan change
func schedulePlanChange(ctx context.Context, keyID string, change PendingPlanChange) error {
	// Assign an ID based on timestamp to keep ordering and uniqueness
	if change.ID == "" {
		change.ID = fmt.Sprintf("%s-%d", keyID, time.Now().UTC().UnixNano())
	}

	data, err := json.Marshal(change)
	if err != nil {
		return fmt.Errorf("failed to marshal pending change: %w", err)
	}

	// Push to the list of pending changes for this key
	if err := client.RPush(ctx, "pending_plan_changes:"+keyID, data).Err(); err != nil {
		return fmt.Errorf("failed to append pending change: %w", err)
	}

	// Also set an expiry on a side key to ensure list is kept at least 2 years
	client.Expire(ctx, "pending_plan_changes:"+keyID, 2*365*24*time.Hour)
	return nil
}

// Helper function to apply pending plan changes
func applyPendingPlanChange(ctx context.Context, keyID string, change PendingPlanChange) error {
	// Get the current API key
	apiKey, err := getAPIKey(ctx, keyID)
	if err != nil {
		return fmt.Errorf("failed to get API key: %w", err)
	}

	// Apply the changes (tier remains unchanged)
	apiKey.RateLimit = change.NewRateLimit
	apiKey.MonthlyQuota = change.NewMonthlyQuota

	// Clear old monthly usage data since we're starting a new billing cycle
	monthKeys, _ := client.Keys(ctx, fmt.Sprintf("usage_month:%s:*", keyID)).Result()
	for _, key := range monthKeys {
		client.Del(ctx, key)
	}

	// Save the updated key
	data, err := json.Marshal(apiKey)
	if err != nil {
		return fmt.Errorf("failed to marshal updated API key: %w", err)
	}

	err = client.Set(ctx, "api_key:"+keyID, data, 0).Err()
	if err != nil {
		return fmt.Errorf("failed to save updated API key: %w", err)
	}

	// Remove this specific pending change from the list (linear scan remove)
	listKey := "pending_plan_changes:" + keyID
	entries, err := client.LRange(ctx, listKey, 0, -1).Result()
	if err == nil {
		for _, raw := range entries {
			var item PendingPlanChange
			if json.Unmarshal([]byte(raw), &item) == nil && item.ID == change.ID {
				// Use LREM to remove the first occurrence of this entry
				client.LRem(ctx, listKey, 1, raw)
				break
			}
		}
	}
	return nil
}

// Background processor for plan changes
func startPlanChangeProcessor() {
	ticker := time.NewTicker(1 * time.Hour) // Run every hour
	defer ticker.Stop()

	for {
		select {
		case <-ticker.C:
			processPendingPlanChanges()
		}
	}
}

// Process all pending plan changes that are due
func processPendingPlanChanges() {
	ctx := context.Background()
	now := time.Now().UTC()

	// Get all pending plan change lists
	keys, err := client.Keys(ctx, "pending_plan_changes:*").Result()
	if err != nil {
		return
	}

	for _, key := range keys {
		keyID := key[len("pending_plan_changes:"):]

		// Iterate over all pending changes in the list
		entries, err := client.LRange(ctx, key, 0, -1).Result()
		if err != nil {
			continue
		}

		for _, raw := range entries {
			var change PendingPlanChange
			if err := json.Unmarshal([]byte(raw), &change); err != nil {
				continue
			}
			// Apply if due
			if now.After(change.EffectiveDate) || now.Equal(change.EffectiveDate) {
				if err := applyPendingPlanChange(ctx, keyID, change); err != nil {
					continue
				}
			}
		}
	}
}

// Helper function to get active keys for a wallet
func getActiveKeysForWallet(ctx context.Context, walletAddress string) ([]APIKey, error) {
	// Get key IDs from wallet_keys set
	keyIDs, err := client.SMembers(ctx, "wallet_keys:"+walletAddress).Result()
	if err != nil {
		return nil, fmt.Errorf("failed to get keys for wallet: %w", err)
	}

	var activeKeys []APIKey
	now := time.Now().UTC()

	for _, keyID := range keyIDs {
		apiKey, err := getAPIKey(ctx, keyID)
		if err != nil {
			continue // Skip keys that can't be retrieved
		}

		// Only include active keys that haven't expired
		if apiKey.Status == "active" && (apiKey.ExpiryDate.IsZero() || now.Before(apiKey.ExpiryDate)) {
			activeKeys = append(activeKeys, apiKey)
		}
	}

	return activeKeys, nil
}

// Helper function to check if a key is expired
func isKeyExpired(apiKey APIKey) bool {
	if apiKey.ExpiryDate.IsZero() {
		return false // Keys without expiry date are considered never expired
	}
	return time.Now().UTC().After(apiKey.ExpiryDate)
}

// Helper function to check if a plan is different
func isDifferentPlan(existing APIKey, newTier string, newRateLimit int, newMonthlyQuota int64) bool {
	// Treat zero/empty values as "no change" to avoid misclassifying extensions
	effectiveRateLimit := newRateLimit
	if effectiveRateLimit == 0 {
		effectiveRateLimit = existing.RateLimit
	}

	effectiveMonthlyQuota := newMonthlyQuota
	if effectiveMonthlyQuota == 0 {
		effectiveMonthlyQuota = existing.MonthlyQuota
	}

	// Tier changes are not supported via updates; only rate limit and monthly quota differences matter
	return existing.RateLimit != effectiveRateLimit ||
		existing.MonthlyQuota != effectiveMonthlyQuota
}

// Helper function to find the best active key (most recent non-expired)
func findBestActiveKey(keys []APIKey) *APIKey {
	if len(keys) == 0 {
		return nil
	}

	var bestKey *APIKey
	now := time.Now().UTC()

	for i := range keys {
		key := &keys[i]

		// Skip expired keys
		if !key.ExpiryDate.IsZero() && now.After(key.ExpiryDate) {
			continue
		}

		// Skip inactive keys
		if key.Status != "active" {
			continue
		}

		// If this is the first valid key or this key was created more recently
		if bestKey == nil || key.KeyCreatedAt.After(bestKey.KeyCreatedAt) {
			bestKey = key
		}
	}

	return bestKey
}

// Helper function to create a new key immediately (used for new users, free tier replacements, expired key replacements)
func createNewKeyImmediately(ctx context.Context, input KeyInput) (APIKey, error) {
	return createAPIKey(ctx, input)
}

// Helper function to schedule a plan change for an existing key
func schedulePlanChangeForKey(ctx context.Context, existingKey APIKey, input KeyInput) (map[string]interface{}, error) {
	tier := input.Tier
	if tier == "" {
		tier = existingKey.Tier
	}
	preset := presetForTier(tier)
	newRateLimit := input.RateLimit
	if newRateLimit == 0 {
		newRateLimit = preset.RateLimit
	}
	newMonthlyQuota := input.MonthlyQuota
	if newMonthlyQuota == 0 {
		newMonthlyQuota = preset.MonthlyQuota
	}

	// Determine change type only by quotas/limits (tier does not change)
	changeType := "upgrade"
	if newRateLimit < existingKey.RateLimit || newMonthlyQuota < existingKey.MonthlyQuota {
		changeType = "downgrade"
	}
	if newRateLimit > existingKey.RateLimit || newMonthlyQuota > existingKey.MonthlyQuota {
		changeType = "upgrade"
	}

	// Extend the existing key's expiry now, so paid time is appended without changing current plan
	monthsToAdd := input.Months
	if monthsToAdd <= 0 {
		monthsToAdd = 1
	}

	if existingKey.ExpiryDate.IsZero() {
		existingKey.ExpiryDate = time.Now().UTC().AddDate(0, monthsToAdd, 0)
	} else {
		existingKey.ExpiryDate = existingKey.ExpiryDate.AddDate(0, monthsToAdd, 0)
	}

	// Persist only the expiry change (keeping other fields as-is for now)
	if err := updateAPIKey(ctx, existingKey.KeyID, existingKey); err != nil {
		return nil, fmt.Errorf("failed to extend key expiry while scheduling plan change: %w", err)
	}

	// Effective date is the end of the paid period (expiry after extension)
	effectiveDate := existingKey.ExpiryDate

	// Create pending plan change
	pendingChange := PendingPlanChange{
		NewRateLimit:    newRateLimit,
		NewMonthlyQuota: newMonthlyQuota,
		EffectiveDate:   effectiveDate,
		ScheduledAt:     time.Now().UTC(),
		TxHash:          input.TxHash,
		ChangeType:      changeType,
	}

	// Schedule the change
	if err := schedulePlanChange(ctx, existingKey.KeyID, pendingChange); err != nil {
		return nil, fmt.Errorf("failed to schedule plan change: %w", err)
	}

	// Return response for scheduled plan change
	response := map[string]interface{}{
		"type":              "plan_change_scheduled",
		"message":           "Plan change scheduled for next billing cycle",
		"key_id":            existingKey.KeyID,
		"effective_date":    effectiveDate,
		"current_tier":      existingKey.Tier,
		"change_type":       changeType,
		"tx_hash":           input.TxHash,
		"days_until_change": int64(effectiveDate.Sub(time.Now().UTC()).Hours() / 24),
		"expiry_date":       existingKey.ExpiryDate,
		"months_added":      monthsToAdd,
	}

	return response, nil
}

// Helper function to replace an existing key with a new one
func replaceExistingKey(ctx context.Context, oldKey APIKey, input KeyInput) (APIKey, error) {
	// Deactivate the old key
	oldKey.Status = "inactive"
	updateAPIKey(ctx, oldKey.KeyID, oldKey)

	// Remove old key from wallet_keys set if wallet address exists
	if input.WalletAddress != "" {
		client.SRem(ctx, "wallet_keys:"+input.WalletAddress, oldKey.KeyID)
	}

	// Create new key
	return createNewKeyImmediately(ctx, input)
}

// Helper function to extend an existing key's expiry
func extendExistingKey(ctx context.Context, existingKey APIKey, input KeyInput) (map[string]interface{}, error) {
	// Extend the expiry date
	if input.Months <= 0 {
		input.Months = 1
	}

	if existingKey.ExpiryDate.IsZero() {
		existingKey.ExpiryDate = time.Now().UTC().AddDate(0, input.Months, 0)
	} else {
		existingKey.ExpiryDate = existingKey.ExpiryDate.AddDate(0, input.Months, 0)
	}

	// Update the key
	if err := updateAPIKey(ctx, existingKey.KeyID, existingKey); err != nil {
		return nil, fmt.Errorf("failed to extend key expiry: %w", err)
	}

	// Return renewal response
	response := map[string]interface{}{
		"type":         "key_renewed",
		"message":      "Existing key expiry extended",
		"key_id":       existingKey.KeyID,
		"expiry_date":  existingKey.ExpiryDate,
		"months_added": input.Months,
		"tx_hash":      input.TxHash,
	}

	return response, nil
}

// Helper function to record transaction hash for a wallet
func recordTransactionHash(ctx context.Context, walletAddress, txHash string) error {
	if walletAddress == "" || txHash == "" {
		return nil
	}

	return client.SAdd(ctx, "wallet_txs:"+walletAddress, txHash).Err()
}

// Helper function to add key to wallet
func addKeyToWallet(ctx context.Context, walletAddress, keyID string) error {
	if walletAddress == "" {
		return nil
	}

	return client.SAdd(ctx, "wallet_keys:"+walletAddress, keyID).Err()
}

// Main decision function for handling existing keys
func handleExistingKey(ctx context.Context, existingKey APIKey, input KeyInput) (interface{}, string, error) {
	// Case 1: Free tier → Replace immediately
	if existingKey.Tier == "free" {
		newKey, err := replaceExistingKey(ctx, existingKey, input)
		if err != nil {
			return nil, "", fmt.Errorf("failed to replace free tier key: %w", err)
		}
		return newKey, "key_created", nil
	}

	// Case 2: Expired key → Replace immediately
	if isKeyExpired(existingKey) {
		newKey, err := replaceExistingKey(ctx, existingKey, input)
		if err != nil {
			return nil, "", fmt.Errorf("failed to replace expired key: %w", err)
		}
		return newKey, "key_created", nil
	}

	// Case 3: Different plan → Schedule change
	if isDifferentPlan(existingKey, input.Tier, input.RateLimit, input.MonthlyQuota) {
		response, err := schedulePlanChangeForKey(ctx, existingKey, input)
		if err != nil {
			return nil, "", fmt.Errorf("failed to schedule plan change: %w", err)
		}
		return response, "plan_change_scheduled", nil
	}

	// Case 4: Same plan → Extend expiry
	response, err := extendExistingKey(ctx, existingKey, input)
	if err != nil {
		return nil, "", fmt.Errorf("failed to extend key: %w", err)
	}
	return response, "key_renewed", nil
}
