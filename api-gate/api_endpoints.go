package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/gorilla/mux"
	"github.com/redis/go-redis/v9"
	log "github.com/sirupsen/logrus"
)

// API: List API keys
func listKeysHandler(w http.ResponseWriter, r *http.Request) {
	ctx := context.Background()
	apiKeys, err := getAllAPIKeys(ctx)
	if err != nil {
		log.WithError(err).Error("Failed to fetch keys")
		http.Error(w, "Failed to fetch keys", http.StatusInternalServerError)
		return
	}

	type APIKeyWithUsage struct {
		APIKey
		UsageThisMonth int64 `json:"usage_this_month"`
	}

	// Fetch every key's current-cycle usage in one round trip.
	now := time.Now().UTC()
	pipe := client.Pipeline()
	usageCmds := make([]*redis.StringCmd, len(apiKeys))
	for i, apiKey := range apiKeys {
		cycleStart := billingCycleStart(apiKey.KeyCreatedAt, now)
		usageCmds[i] = pipe.Get(ctx, fmt.Sprintf("usage_month:%s:%s", apiKey.KeyID, cycleStart.Format("2006-01-02")))
	}
	if _, err := pipe.Exec(ctx); err != nil && err != redis.Nil {
		log.WithError(err).Error("Failed to fetch key usage")
	}

	apiKeysWithUsage := make([]APIKeyWithUsage, 0, len(apiKeys))
	for i, apiKey := range apiKeys {
		apiKey.KeyHash = ""
		apiKey.KeySalt = ""

		// Ensure AllowedOrigins is never nil
		if apiKey.AllowedOrigins == nil {
			apiKey.AllowedOrigins = []string{}
		}

		usage, _ := usageCmds[i].Int64()
		apiKeysWithUsage = append(apiKeysWithUsage, APIKeyWithUsage{
			APIKey:         apiKey,
			UsageThisMonth: usage,
		})
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(apiKeysWithUsage)
}

// Helper function to check if a transaction hash has been used by a specific wallet
func isTxHashUsed(ctx context.Context, walletAddress string, txHash string) (bool, error) {
	// If no wallet address is provided, return an error
	if walletAddress == "" {
		return false, fmt.Errorf("wallet address is required to check transaction hash")
	}

	// Check if this transaction hash exists in the wallet's tx set
	exists, err := client.SIsMember(ctx, "wallet_txs:"+walletAddress, txHash).Result()
	if err != nil {
		return false, fmt.Errorf("failed to check transaction hash: %w", err)
	}

	return exists, nil
}

func addKeyHandler(w http.ResponseWriter, r *http.Request) {
	var input KeyInput
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
		http.Error(w, "Invalid request body", http.StatusBadRequest)
		return
	}

	ctx := r.Context()

	// Validate WalletAddress for paid tiers
	if input.Tier != "free" && len(strings.TrimSpace(input.WalletAddress)) == 0 {
		log.Error("WalletAddress is required for paid tier")
		http.Error(w, "Invalid request body, WalletAddress is required for paid tier", http.StatusBadRequest)
		return
	}

	// Validate TxHash requirement for paid tiers
	if input.Tier != "free" && len(strings.TrimSpace(input.TxHash)) == 0 {
		log.Error("TxHash is required for paid tier")
		http.Error(w, "Invalid request body, TxHash is required for paid tier", http.StatusBadRequest)
		return
	}

	// If TxHash is provided, validate it's not already used by the wallet
	if input.TxHash != "" && input.WalletAddress != "" {
		used, err := isTxHashUsed(ctx, input.WalletAddress, input.TxHash)
		if err != nil {
			log.WithError(err).Error("Failed to check transaction hash")
			http.Error(w, "Failed to validate transaction hash", http.StatusInternalServerError)
			return
		}

		if used {
			log.Errorf("Transaction %s already been used by this wallet %s", input.TxHash, input.WalletAddress)
			http.Error(w, "Transaction hash has already been used by this wallet", http.StatusBadRequest)
			return
		}
	}

	// Special case: allow creating a free key even if wallet has paid keys (max 1 free per wallet)
	if input.Tier == "free" && input.WalletAddress != "" {
		activeKeys, err := getActiveKeysForWallet(ctx, input.WalletAddress)
		if err != nil {
			log.WithError(err).WithField("wallet_address", input.WalletAddress).Error("Failed to get active keys for wallet")
			http.Error(w, "Failed to check existing keys", http.StatusInternalServerError)
			return
		}

		// Check if a free key already exists for this wallet
		hasFree := false
		for _, k := range activeKeys {
			if k.Tier == "free" && k.Status == "active" && (k.ExpiryDate.IsZero() || time.Now().UTC().Before(k.ExpiryDate)) {
				hasFree = true
				break
			}
		}

		if hasFree {
			http.Error(w, "A free key already exists for this wallet", http.StatusBadRequest)
			return
		}

		// Create a new free key without modifying existing paid keys
		apiKey, err := createNewKeyImmediately(ctx, input)
		if err != nil {
			log.WithError(err).Error("Failed to create new free key")
			http.Error(w, "Failed to create key", http.StatusInternalServerError)
			return
		}

		if err := addKeyToWallet(ctx, input.WalletAddress, apiKey.KeyID); err != nil {
			log.WithError(err).WithField("wallet_address", input.WalletAddress).Error("Failed to add key to wallet")
		}

		// Return new key response
		resp := struct {
			APIKey
			Type    string `json:"type"`
			Message string `json:"message"`
		}{
			APIKey:  apiKey,
			Type:    "key_created",
			Message: "IMPORTANT: The raw API key will only be shown once. Please store it securely.",
		}

		w.WriteHeader(http.StatusCreated)
		json.NewEncoder(w).Encode(resp)
		emitAdmin(r, adminRecord{Action: "create", KeyID: apiKey.KeyID, Tier: apiKey.Tier, Wallet: input.WalletAddress})
		return
	}

	// For paid tiers, always create a new key regardless of existing keys

	// No existing keys OR need to create new key → Create new key immediately
	apiKey, err := createNewKeyImmediately(ctx, input)
	if err != nil {
		log.WithError(err).Error("Failed to create new key")
		http.Error(w, "Failed to create key", http.StatusInternalServerError)
		return
	}

	// Add key to wallet and record transaction
	if err := addKeyToWallet(ctx, input.WalletAddress, apiKey.KeyID); err != nil {
		log.WithError(err).WithField("wallet_address", input.WalletAddress).Error("Failed to add key to wallet")
	}

	if err := recordTransactionHash(ctx, input.WalletAddress, input.TxHash); err != nil {
		log.WithError(err).WithField("wallet_address", input.WalletAddress).Error("Failed to record transaction hash")
	}

	// Return new key response
	resp := struct {
		APIKey
		Type    string `json:"type"`
		Message string `json:"message"`
	}{
		APIKey:  apiKey,
		Type:    "key_created",
		Message: "IMPORTANT: The raw API key will only be shown once. Please store it securely.",
	}

	w.WriteHeader(http.StatusCreated)
	json.NewEncoder(w).Encode(resp)
	emitAdmin(r, adminRecord{Action: "create", KeyID: apiKey.KeyID, Tier: apiKey.Tier, Wallet: input.WalletAddress})
}

// API: Update an API key
func updateKeyHandler(w http.ResponseWriter, r *http.Request) {
	key := mux.Vars(r)["key"]
	ctx := context.Background()

	var input struct {
		Status        string    `json:"status"`
		RateLimit     int       `json:"rate_limit"`
		Name          string    `json:"name"`
		Email         string    `json:"email"`
		WalletAddress string    `json:"wallet_address"`
		Days          int       `json:"days"`
		MonthlyQuota  int64     `json:"monthly_quota"`
		ExpiryDate    time.Time `json:"expiry_date"`
	}
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
		http.Error(w, "Invalid request body", http.StatusBadRequest)
		return
	}

	existingData, err := client.Get(ctx, "api_key:"+key).Result()
	if errors.Is(err, redis.Nil) || existingData == "" {
		http.Error(w, "API key not found", http.StatusNotFound)
		return
	} else if err != nil {
		log.WithError(err).Error("Failed to fetch key")
		http.Error(w, "Failed to fetch key", http.StatusInternalServerError)
		return
	}

	var existingKey APIKey
	json.Unmarshal([]byte(existingData), &existingKey)

	// Update fields if provided
	if input.Status != "" {
		existingKey.Status = input.Status
	}
	if input.RateLimit > 0 {
		existingKey.RateLimit = input.RateLimit
	}
	if input.Name != "" {
		existingKey.Name = input.Name
	}
	if input.Email != "" {
		existingKey.Email = input.Email
	}
	if input.MonthlyQuota > 0 {
		existingKey.MonthlyQuota = input.MonthlyQuota
	}
	if input.Days != 0 {
		existingKey.ExpiryDate = time.Now().UTC().Add(time.Duration(input.Days) * 24 * time.Hour)
	}
	if !input.ExpiryDate.IsZero() {
		existingKey.ExpiryDate = input.ExpiryDate
	}

	data, _ := json.Marshal(existingKey)
	err = client.Set(ctx, "api_key:"+key, data, 0).Err()
	if err != nil {
		log.WithError(err).Error("Failed to update key")
		http.Error(w, "Failed to update key", http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(existingKey)
	emitAdmin(r, adminRecord{Action: "update", KeyID: existingKey.KeyID, Tier: existingKey.Tier})
}

func deleteKeyHandler(w http.ResponseWriter, r *http.Request) {
	key := mux.Vars(r)["key"]
	ctx := context.Background()

	// Get the wallet to update wallet_keys set
	walletAddress, err := getWalletForKey(ctx, key)
	if err == nil && walletAddress != "" {
		err := client.SRem(ctx, "wallet_keys:"+walletAddress, key).Err()
		if err != nil {
			log.WithError(err).WithFields(log.Fields{
				"wallet": walletAddress,
				"key_id": key,
			}).Warn("Failed to remove key from wallet_keys set")
		}
	}

	err = client.Del(ctx, "api_key:"+key).Err()
	if err != nil {
		log.WithError(err).Error("Failed to delete key")
		http.Error(w, "Failed to delete key", http.StatusInternalServerError)
		return
	}

	emitAdmin(r, adminRecord{Action: "delete", KeyID: key, Wallet: walletAddress})

	if r.Method == "POST" {
		dest := appendQuery(returnToFrom(r, "/keys"), "deleted", "1")
		safeDest := safeReturnTo(dest, "/keys?deleted=1")
		http.Redirect(w, r, safeDest, http.StatusSeeOther)
	} else {
		w.WriteHeader(http.StatusNoContent)
	}
}

// API: View stats for an API key
func statsHandler(w http.ResponseWriter, r *http.Request) {
	keyID := mux.Vars(r)["key"]
	ctx := context.Background()

	// Get the key to ensure it exists
	apiKey, err := getAPIKey(ctx, keyID)
	if err != nil {
		log.WithError(err).Error("Failed to fetch key for stats")
		http.Error(w, "API key not found", http.StatusNotFound)
		return
	}

	// Current time in UTC for consistent querying
	now := time.Now().UTC()

	// Minute-level buckets are only kept for the last 24 hours, and their exact
	// names are unknown up front, so they have to be discovered first.
	ratePrefix := fmt.Sprintf("rate:%s:", keyID)
	minuteKeys := minuteBucketKeys(ctx, keyID, now)

	// Daily usage for the last 90 days (primary analytics data)
	days := make([]string, 90)
	dayKeys := make([]string, 90)
	for i := range days {
		days[i] = now.AddDate(0, 0, -i).Format("2006-01-02")
		dayKeys[i] = fmt.Sprintf("usage_day:%s:%s", keyID, days[i])
	}

	// Billing-cycle usage for up to the last 12 cycles (same keys the proxy writes).
	monthKeys := usageCycleRedisKeys(keyID, apiKey.KeyCreatedAt, now, 12)

	currentCycleStart := billingCycleStart(apiKey.KeyCreatedAt, now)
	currentMonth := currentCycleStart.Format("2006-01-02")
	currentDay := now.Format("2006-01-02")

	// Every remaining read is independent, so fetch them all in one round trip.
	pipe := client.Pipeline()
	totalCmd := pipe.Get(ctx, "usage_total:"+keyID)
	var minuteCmd *redis.SliceCmd
	if len(minuteKeys) > 0 {
		minuteCmd = pipe.MGet(ctx, minuteKeys...)
	}
	dailyCmd := pipe.MGet(ctx, dayKeys...)
	var monthlyCmd *redis.SliceCmd
	if len(monthKeys) > 0 {
		monthlyCmd = pipe.MGet(ctx, monthKeys...)
	}
	monthlyUsageCmd := pipe.Get(ctx, fmt.Sprintf("usage_month:%s:%s", keyID, currentMonth))
	dailyUsageCmd := pipe.Get(ctx, fmt.Sprintf("usage_day:%s:%s", keyID, currentDay))
	if _, err := pipe.Exec(ctx); err != nil && err != redis.Nil {
		log.WithError(err).Error("Failed to fetch usage stats")
	}

	total, err := totalCmd.Int64()
	if err != nil && err != redis.Nil {
		log.WithError(err).Error("Failed to fetch total")
	}

	var minuteStats = make(map[string]int64)
	if minuteCmd != nil {
		minuteVals, _ := minuteCmd.Result()
		for i, val := range minuteVals {
			if count, ok := parseCounter(val); ok {
				minuteStats[strings.TrimPrefix(minuteKeys[i], ratePrefix)] = count
			}
		}
	}

	var dailyStats = make(map[string]int64)
	dailyVals, _ := dailyCmd.Result()
	for i, val := range dailyVals {
		if count, ok := parseCounter(val); ok {
			dailyStats[days[i]] = count
		}
	}

	var monthlyStats = make(map[string]int64)
	if monthlyCmd != nil {
		monthlyVals, _ := monthlyCmd.Result()
		for i, val := range monthlyVals {
			if count, ok := parseCounter(val); ok {
				monthlyStats[usageKeyLabel(monthKeys[i])] = count
			}
		}
	}

	monthlyUsage, _ := monthlyUsageCmd.Int64()
	dailyUsage, _ := dailyUsageCmd.Int64()

	resp := struct {
		TotalRequests int64            `json:"total_requests"`
		CurrentMonth  string           `json:"current_month"`
		CurrentDay    string           `json:"current_day"`
		MonthlyUsage  int64            `json:"monthly_usage"`
		DailyUsage    int64            `json:"daily_usage"`
		MinuteStats   map[string]int64 `json:"minute_stats"`
		DailyStats    map[string]int64 `json:"daily_stats"`
		MonthlyStats  map[string]int64 `json:"monthly_stats"`
	}{
		TotalRequests: total,
		CurrentMonth:  currentMonth,
		CurrentDay:    currentDay,
		MonthlyUsage:  monthlyUsage,
		DailyUsage:    dailyUsage,
		MinuteStats:   minuteStats,
		DailyStats:    dailyStats,
		MonthlyStats:  monthlyStats,
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(resp)
}

// API: Renew an API key
func renewKeyHandler(w http.ResponseWriter, r *http.Request) {
	keyID := mux.Vars(r)["key"]
	ctx := context.Background()

	// Check if the key exists and get its data
	exists, err := client.Exists(ctx, "api_key:"+keyID).Result()
	if err != nil {
		log.WithError(err).Error("Failed to check if key exists")
		http.Error(w, "Internal server error", http.StatusInternalServerError)
		return
	}

	if exists == 0 {
		http.Error(w, "API key not found", http.StatusNotFound)
		return
	}

	// Get the key data
	keyData, err := client.Get(ctx, "api_key:"+keyID).Result()
	if err != nil {
		log.WithError(err).Error("Failed to get key data")
		http.Error(w, "Failed to get key data", http.StatusInternalServerError)
		return
	}

	var apiKey APIKey
	if err := json.Unmarshal([]byte(keyData), &apiKey); err != nil {
		log.WithError(err).Error("Failed to unmarshal key data")
		http.Error(w, "Failed to unmarshal key data", http.StatusInternalServerError)
		return
	}

	// Enforce that the key is a paid-tier key
	if apiKey.Tier == "free" {
		http.Error(w, "Free-tier keys cannot be renewed through this endpoint", http.StatusBadRequest)
		return
	}

	// Get the wallet address associated with this key
	walletAddress, err := getWalletForKey(ctx, keyID)
	if err != nil {
		log.WithError(err).WithField("key_id", keyID).Error("Failed to find wallet for key")
		http.Error(w, "This key doesn't have a wallet address associated with it", http.StatusBadRequest)
		return
	}

	// Process the request body
	var requestBody struct {
		TxHash       string `json:"tx_hash"`
		Tier         string `json:"tier"`
		Months       int    `json:"months"`
		RateLimit    int    `json:"rate_limit"`
		MonthlyQuota int64  `json:"monthly_quota"`
	}

	if err := json.NewDecoder(r.Body).Decode(&requestBody); err != nil {
		http.Error(w, "Invalid request body", http.StatusBadRequest)
		return
	}

	// Enforce mandatory TxHash
	if requestBody.TxHash == "" {
		http.Error(w, "Transaction hash is required for renewal", http.StatusBadRequest)
		return
	}

	// Validate months (default to 1 if not provided or invalid)
	if requestBody.Months <= 0 {
		requestBody.Months = 1
	}

	// Check if TxHash already used by this wallet
	used, err := isTxHashUsed(ctx, walletAddress, requestBody.TxHash)
	if err != nil {
		log.WithError(err).Error("Failed to check transaction hash")
		http.Error(w, "Failed to validate transaction hash", http.StatusInternalServerError)
		return
	}

	if used {
		log.WithField("key_id", keyID).Info("Transaction hash already exists for this wallet, renewal aborted")
		http.Error(w, "Transaction hash already used by this wallet", http.StatusBadRequest)
		return
	}

	now := time.Now().UTC()
	isExpired := !apiKey.ExpiryDate.IsZero() && now.After(apiKey.ExpiryDate)

	// Determine desired values from request (tier cannot change via renewal)
	desiredTier := apiKey.Tier
	desiredRate := apiKey.RateLimit
	if requestBody.RateLimit > 0 {
		desiredRate = requestBody.RateLimit
	}
	desiredQuota := apiKey.MonthlyQuota
	if requestBody.MonthlyQuota > 0 {
		desiredQuota = requestBody.MonthlyQuota
	}

	// Handle expired keys: apply requested plan immediately since a new cycle starts
	if isExpired {
		// Reset KeyCreatedAt to now to start a new billing cycle
		apiKey.KeyCreatedAt = now
		log.WithField("key_id", keyID).Info("Key was expired, resetting KeyCreatedAt for new billing cycle")

		// Clear old usage_month keys to reset quota
		monthKeys, _ := client.Keys(ctx, fmt.Sprintf("usage_month:%s:*", keyID)).Result()
		for _, key := range monthKeys {
			client.Del(ctx, key)
		}
		log.WithField("key_id", keyID).Info("Cleared old monthly usage keys due to expiration")

		// Apply the desired plan immediately
		originalRate := apiKey.RateLimit
		originalQuota := apiKey.MonthlyQuota
		originalTier := apiKey.Tier
		apiKey.Tier = desiredTier
		apiKey.RateLimit = desiredRate
		apiKey.MonthlyQuota = desiredQuota
		if apiKey.Tier != originalTier {
			log.WithFields(log.Fields{"key_id": keyID, "from": originalTier, "to": apiKey.Tier}).Info("Tier changed during renewal (expired)")
		}
		if apiKey.RateLimit != originalRate {
			log.WithFields(log.Fields{"key_id": keyID, "from": originalRate, "to": apiKey.RateLimit}).Info("Updated rate limit during renewal (expired)")
		}
		if apiKey.MonthlyQuota != originalQuota {
			log.WithFields(log.Fields{"key_id": keyID, "from": originalQuota, "to": apiKey.MonthlyQuota}).Info("Updated monthly quota during renewal (expired)")
		}
	} else {
		// Non-expired keys: schedule downgrades for next cycle; apply upgrades immediately
		isDowngrade := desiredRate < apiKey.RateLimit || desiredQuota < apiKey.MonthlyQuota

		if isDowngrade {
			// Schedule plan change at next billing cycle, do not update current plan now
			// Use expiry as the effective boundary (paid plans always have expiry)
			effective := apiKey.ExpiryDate
			pending := PendingPlanChange{
				NewRateLimit:    desiredRate,
				NewMonthlyQuota: desiredQuota,
				EffectiveDate:   effective,
				ScheduledAt:     now,
				TxHash:          requestBody.TxHash,
				ChangeType:      "downgrade",
			}
			if err := schedulePlanChange(ctx, keyID, pending); err != nil {
				log.WithError(err).WithField("key_id", keyID).Error("Failed to schedule plan change during renewal")
				http.Error(w, "Failed to schedule plan change", http.StatusInternalServerError)
				return
			}
			log.WithFields(log.Fields{"key_id": keyID, "effective_date": pending.EffectiveDate}).Info("Scheduled plan downgrade for next billing cycle during renewal")
		} else {
			// Apply upgrades (or same values) immediately (tier does not change via renewal)
			originalRate := apiKey.RateLimit
			originalQuota := apiKey.MonthlyQuota
			apiKey.RateLimit = desiredRate
			apiKey.MonthlyQuota = desiredQuota
			if apiKey.RateLimit != originalRate {
				log.WithFields(log.Fields{"key_id": keyID, "from": originalRate, "to": apiKey.RateLimit}).Info("Updated rate limit during renewal")
			}
			if apiKey.MonthlyQuota != originalQuota {
				log.WithFields(log.Fields{"key_id": keyID, "from": originalQuota, "to": apiKey.MonthlyQuota}).Info("Updated monthly quota during renewal")
			}
		}
	}

	if isExpired {
		// Start from now for expired keys
		apiKey.ExpiryDate = now.AddDate(0, requestBody.Months, 0)
	} else {
		// Extend from current ExpiryDate or now if unset
		apiKey.ExpiryDate = apiKey.ExpiryDate.AddDate(0, requestBody.Months, 0)
	}

	// Add TxHash to wallet_txs set
	err = client.SAdd(ctx, "wallet_txs:"+walletAddress, requestBody.TxHash).Err()
	if err != nil {
		log.WithError(err).WithFields(log.Fields{
			"wallet_address": walletAddress,
			"tx_hash":        requestBody.TxHash,
		}).Error("Failed to update wallet_txs set")
		http.Error(w, "Failed to record transaction hash", http.StatusInternalServerError)
		return
	}

	// Save the updated key data
	updatedData, err := json.Marshal(apiKey)
	if err != nil {
		log.WithError(err).Error("Failed to marshal updated key data")
		http.Error(w, "Failed to update key", http.StatusInternalServerError)
		return
	}
	if err := client.Set(ctx, "api_key:"+keyID, updatedData, 0).Err(); err != nil {
		log.WithError(err).Error("Failed to update key")
		http.Error(w, "Failed to update key", http.StatusInternalServerError)
		return
	}

	// Calculate days until expiry
	var daysUntilExpiry int64
	var expiryDisplay string

	if !apiKey.ExpiryDate.IsZero() {
		duration := apiKey.ExpiryDate.Sub(now)
		daysUntilExpiry = int64(duration.Hours() / 24)
		expiryDisplay = apiKey.ExpiryDate.Format("2006-01-02 15:04:05")
	}

	response := struct {
		KeyID           string    `json:"key_id"`
		ExpiryDate      time.Time `json:"expiry_date,omitempty"`
		DaysUntilExpiry int64     `json:"days_until_expiry"`
		ExpiryDisplay   string    `json:"expiry_display,omitempty"`
		Tier            string    `json:"tier"`
		MonthsPurchased int       `json:"months_purchased"`
		TxHash          string    `json:"tx_hash"`
		WalletAddress   string    `json:"wallet_address"`
		RateLimit       int       `json:"rate_limit"`
		MonthlyQuota    int64     `json:"monthly_quota"`
	}{
		KeyID:           keyID,
		ExpiryDate:      apiKey.ExpiryDate,
		DaysUntilExpiry: daysUntilExpiry,
		ExpiryDisplay:   expiryDisplay,
		Tier:            apiKey.Tier,
		MonthsPurchased: requestBody.Months,
		TxHash:          requestBody.TxHash,
		WalletAddress:   walletAddress,
		RateLimit:       apiKey.RateLimit,
		MonthlyQuota:    apiKey.MonthlyQuota,
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(response)
	emitAdmin(r, adminRecord{Action: "renew", KeyID: keyID, Tier: apiKey.Tier, Wallet: walletAddress})
}

// API: Retrieve API keys by wallet address
func getKeysByWalletHandler(w http.ResponseWriter, r *http.Request) {
	walletAddress := mux.Vars(r)["wallet_address"]
	if walletAddress == "" {
		http.Error(w, "Wallet address is required", http.StatusBadRequest)
		return
	}

	ctx := context.Background()

	// Get key IDs from wallet_keys set
	keyIDs, err := client.SMembers(ctx, "wallet_keys:"+walletAddress).Result()
	if err != nil {
		log.WithError(err).WithField("wallet", walletAddress).Error("Failed to get keys for wallet")
		http.Error(w, "Failed to fetch keys", http.StatusInternalServerError)
		return
	}

	if len(keyIDs) == 0 {
		http.Error(w, "No API keys found for this wallet address", http.StatusNotFound)
		return
	}

	var matchingKeys []APIKey
	for _, keyID := range keyIDs {
		apiKey, err := getAPIKey(ctx, keyID)
		if err != nil {
			log.WithError(err).WithFields(log.Fields{
				"wallet": walletAddress,
				"key_id": keyID,
			}).Warn("Failed to get key data")
			continue
		}

		// Remove sensitive fields before sending to client
		apiKey.KeyHash = ""
		apiKey.KeySalt = ""
		matchingKeys = append(matchingKeys, apiKey)
	}

	// Calculate usage data for each key
	type APIKeyWithUsage struct {
		APIKey
		UsageThisMonth int64 `json:"usage_this_month"`
	}

	now := time.Now().UTC()
	var keysWithUsage []APIKeyWithUsage
	for _, apiKey := range matchingKeys {
		cycleStart := billingCycleStart(apiKey.KeyCreatedAt, now)
		usageKey := fmt.Sprintf("usage_month:%s:%s", apiKey.KeyID, cycleStart.Format("2006-01-02"))
		usage, _ := client.Get(ctx, usageKey).Int64()

		keysWithUsage = append(keysWithUsage, APIKeyWithUsage{
			APIKey:         apiKey,
			UsageThisMonth: usage,
		})
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(keysWithUsage)
}

// API: Regenerate an API key
func regenerateKeyHandler(w http.ResponseWriter, r *http.Request) {
	keyID := mux.Vars(r)["key"]
	ctx := context.Background()

	// Get the wallet address associated with this key before regenerating
	walletAddress, err := getWalletForKey(ctx, keyID)
	if err != nil {
		log.WithError(err).WithField("key_id", keyID).Info("No wallet found for key during regeneration")
		http.Error(w, "No wallet found for key during regeneration", http.StatusInternalServerError)
		return
	}

	existingData, err := client.Get(ctx, "api_key:"+keyID).Result()
	if err != nil {
		log.WithError(err).Error("Failed to fetch key for regeneration")
		http.Error(w, "API key not found", http.StatusNotFound)
		return
	}

	var existingKey APIKey
	if err := json.Unmarshal([]byte(existingData), &existingKey); err != nil {
		log.WithError(err).Error("Failed to unmarshal key data")
		http.Error(w, "Failed to process existing key data", http.StatusInternalServerError)
		return
	}

	input := KeyInput{
		Name:         existingKey.Name,
		Email:        existingKey.Email,
		MonthlyQuota: existingKey.MonthlyQuota,
		RateLimit:    existingKey.RateLimit,
		Tier:         existingKey.Tier,
	}

	newKey, err := createAPIKey(ctx, input)
	if err != nil {
		log.WithError(err).Error("Failed to create new key during regeneration")
		http.Error(w, "Failed to regenerate key", http.StatusInternalServerError)
		return
	}

	// createAPIKey already stores the prefix index for the new key.
	// Remove the old key's prefix index (best-effort — the old raw key is not
	// available here, so we look it up by scanning prefix keys for the old keyID).
	// This is a maintenance cleanup; a stale entry is harmless since Argon2
	// verification would fail against the new key's hash.
	if oldPrefix, perr := findPrefixForKeyID(ctx, keyID); perr == nil && oldPrefix != "" {
		client.Del(ctx, prefixRedisKey(oldPrefix))
	}

	// Update wallet keys
	client.SRem(ctx, "wallet_keys:"+walletAddress, keyID)
	err = client.SAdd(ctx, "wallet_keys:"+walletAddress, newKey.KeyID).Err()
	if err != nil {
		log.WithError(err).WithFields(log.Fields{
			"wallet_address": walletAddress,
			"key_id":         newKey.KeyID,
		}).Error("Failed to update wallet_keys set")
	}

	// Copy expiry date
	if !existingKey.ExpiryDate.IsZero() {
		newKey.ExpiryDate = existingKey.ExpiryDate
	}

	// Copy creation date to preserve billing cycle
	newKey.KeyCreatedAt = existingKey.KeyCreatedAt

	// Create a copy of the API key for storage, ensuring the raw key is not stored
	storageAPIKey := newKey
	storageAPIKey.Key = ""

	data, _ := json.Marshal(storageAPIKey)
	if err := client.Set(ctx, "api_key:"+newKey.KeyID, data, 0).Err(); err != nil {
		log.WithError(err).Error("Failed to update new key")
	}

	// Transfer usage history (unchanged)
	monthlyKeys, _ := client.Keys(ctx, "usage_month:"+keyID+":*").Result()
	for _, key := range monthlyKeys {
		count, err := client.Get(ctx, key).Int64()
		if err != nil {
			continue
		}
		newKey := strings.Replace(key, "usage_month:"+keyID, "usage_month:"+newKey.KeyID, 1)
		client.Set(ctx, newKey, count, 0)
		client.Del(ctx, key)
	}
	dailyKeys, _ := client.Keys(ctx, "usage_day:"+keyID+":*").Result()
	for _, key := range dailyKeys {
		count, err := client.Get(ctx, key).Int64()
		if err != nil {
			continue
		}
		newKey := strings.Replace(key, "usage_day:"+keyID, "usage_day:"+newKey.KeyID, 1)
		client.Set(ctx, newKey, count, 0)
		client.Del(ctx, key)
	}
	rateKeys, _ := client.Keys(ctx, "rate:"+keyID+":*").Result()
	for _, key := range rateKeys {
		count, err := client.Get(ctx, key).Int64()
		if err != nil {
			continue
		}
		newKey := strings.Replace(key, "rate:"+keyID, "rate:"+newKey.KeyID, 1)
		client.Set(ctx, newKey, count, 0)
		client.Del(ctx, key)
	}
	totalUsage, err := client.Get(ctx, "usage_total:"+keyID).Int64()
	if err == nil {
		client.Set(ctx, "usage_total:"+newKey.KeyID, totalUsage, 0)
		client.Del(ctx, "usage_total:"+keyID)
	}

	// Delete the old key
	client.Del(ctx, "api_key:"+keyID)

	resp := struct {
		APIKey
		Message string `json:"message"`
	}{
		APIKey:  newKey,
		Message: "IMPORTANT: The raw API key will only be shown once. Please store it securely.",
	}

	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusCreated)
	json.NewEncoder(w).Encode(resp)
	emitAdmin(r, adminRecord{Action: "regenerate", KeyID: newKey.KeyID, Tier: newKey.Tier, Wallet: walletAddress, FromKeyID: keyID})
}

// API: Get plan status for a key
func getPlanStatusHandler(w http.ResponseWriter, r *http.Request) {
	keyID := mux.Vars(r)["key"]
	ctx := context.Background()

	// Get API key with pending changes (all queued changes)
	apiKey, err := getAPIKeyWithPendingChanges(ctx, keyID)
	if err != nil {
		http.Error(w, "API key not found", http.StatusNotFound)
		return
	}

	// Get current monthly usage
	now := time.Now().UTC()
	cycleStart := billingCycleStart(apiKey.KeyCreatedAt, now)
	usageKey := fmt.Sprintf("usage_month:%s:%s", apiKey.KeyID, cycleStart.Format("2006-01-02"))
	currentUsage, _ := client.Get(ctx, usageKey).Int64()

	// Calculate days until next billing cycle
	var daysUntilNextCycle int64
	if !apiKey.NextBillingCycle.IsZero() {
		duration := apiKey.NextBillingCycle.Sub(now)
		daysUntilNextCycle = int64(duration.Hours() / 24)
	}

	response := struct {
		KeyID               string              `json:"key_id"`
		CurrentTier         string              `json:"current_tier"`
		CurrentRateLimit    int                 `json:"current_rate_limit"`
		CurrentMonthlyQuota int64               `json:"current_monthly_quota"`
		CurrentUsage        int64               `json:"current_usage"`
		NextBillingCycle    time.Time           `json:"next_billing_cycle"`
		DaysUntilNextCycle  int64               `json:"days_until_next_cycle"`
		PendingPlanChanges  []PendingPlanChange `json:"pending_plan_changes,omitempty"`
		HasPendingChange    bool                `json:"has_pending_change"`
	}{
		KeyID:               keyID,
		CurrentTier:         apiKey.Tier,
		CurrentRateLimit:    apiKey.RateLimit,
		CurrentMonthlyQuota: apiKey.MonthlyQuota,
		CurrentUsage:        currentUsage,
		NextBillingCycle:    apiKey.NextBillingCycle,
		DaysUntilNextCycle:  daysUntilNextCycle,
		PendingPlanChanges:  apiKey.PendingPlanChanges,
		HasPendingChange:    len(apiKey.PendingPlanChanges) > 0,
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(response)
}

// Helper function to get the wallet address associated with a key
func getWalletForKey(ctx context.Context, keyID string) (string, error) {
	wallets, err := scanKeys(ctx, "wallet_keys:*")
	if err != nil {
		return "", fmt.Errorf("failed to get wallet keys: %w", err)
	}
	if len(wallets) == 0 {
		return "", fmt.Errorf("no wallet found for key: %s", keyID)
	}

	pipe := client.Pipeline()
	cmds := make([]*redis.BoolCmd, len(wallets))
	for i, walletKey := range wallets {
		cmds[i] = pipe.SIsMember(ctx, walletKey, keyID)
	}
	if _, err := pipe.Exec(ctx); err != nil && err != redis.Nil {
		return "", fmt.Errorf("failed to check wallet membership: %w", err)
	}

	for i, cmd := range cmds {
		if isMember, err := cmd.Result(); err == nil && isMember {
			return strings.TrimPrefix(wallets[i], "wallet_keys:"), nil
		}
	}

	return "", fmt.Errorf("no wallet found for key: %s", keyID)
}

// CORSUpdateRequest represents the request body for updating CORS origins
type CORSUpdateRequest struct {
	AllowedOrigins []string `json:"allowed_origins"`
}

// API: Update CORS origins for an API key
func updateCORSOriginsHandler(w http.ResponseWriter, r *http.Request) {
	vars := mux.Vars(r)
	keyID := vars["key"]

	var corsUpdate CORSUpdateRequest
	if err := json.NewDecoder(r.Body).Decode(&corsUpdate); err != nil {
		http.Error(w, "Invalid request body", http.StatusBadRequest)
		return
	}

	ctx := context.Background()

	// Get the existing API key
	apiKey, err := getAPIKey(ctx, keyID)
	if err != nil {
		log.WithError(err).Error("Failed to get API key")
		http.Error(w, "API key not found", http.StatusNotFound)
		return
	}

	// Validate origins (no wildcards allowed for security)
	for _, origin := range corsUpdate.AllowedOrigins {
		if origin == "" {
			continue // Skip empty origins
		}

		// Reject wildcard origins for security
		if origin == "*" {
			http.Error(w, "Wildcard origins (*) are not allowed for security reasons", http.StatusBadRequest)
			return
		}

		// Basic URL validation - must be http or https
		if !strings.HasPrefix(origin, "http://") && !strings.HasPrefix(origin, "https://") {
			http.Error(w, fmt.Sprintf("Invalid origin format: %s. Must start with http:// or https://", origin), http.StatusBadRequest)
			return
		}

		// Additional validation to prevent common mistakes
		if strings.Contains(origin, "*") {
			http.Error(w, fmt.Sprintf("Wildcard patterns are not allowed in origins: %s", origin), http.StatusBadRequest)
			return
		}
	}

	// Update the allowed origins
	apiKey.AllowedOrigins = corsUpdate.AllowedOrigins

	// Save the updated key
	data, _ := json.Marshal(apiKey)
	err = client.Set(ctx, "api_key:"+keyID, data, 0).Err()
	if err != nil {
		log.WithError(err).Error("Failed to update API key")
		http.Error(w, "Failed to update CORS origins", http.StatusInternalServerError)
		return
	}

	emitAdmin(r, adminRecord{Action: "cors_update", KeyID: keyID, Tier: apiKey.Tier})

	// Return the updated key (without sensitive data)
	apiKey.KeyHash = ""
	apiKey.KeySalt = ""
	apiKey.Key = ""

	// Ensure AllowedOrigins is never nil in response
	if apiKey.AllowedOrigins == nil {
		apiKey.AllowedOrigins = []string{}
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"success": true,
		"key":     apiKey,
	})
}
