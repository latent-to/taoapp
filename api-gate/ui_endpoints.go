package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/gorilla/mux"
	"github.com/redis/go-redis/v9"
	log "github.com/sirupsen/logrus"
)

const keysPerPage = 50

type keysPageData struct {
	Keys          []enhancedKey
	Stats         keyStatsTotals
	Filter        keysFilter
	ReturnTo      string
	FilteredCount int
	Page          int
	TotalPages    int
	HasPrev       bool
	HasNext       bool
	PrevPage      int
	NextPage      int
}

type editKeyData struct {
	APIKey
	WalletAddress   string
	ExpiryDateStr   string
	ExpiryTimeStr   string
	Snapshot        usageSnapshot
	Usage           string
	Range           int
	RangeOptions    []int
	Series          []namedCount
	SeriesMax       int64
	SeriesTruncated bool
	DaysUntilExpiry int
	HasExpiry       bool
	IsExpired       bool
}

type batchConfirmData struct {
	Tier            string
	UpdateQuota     bool
	NewQuota        int64
	UpdateRateLimit bool
	NewRateLimit    int
	AffectedKeys    []APIKey
	KeyCount        int
}

type keyCreatedData struct {
	APIKey
	Regenerated bool
}

type confirmKeyData struct {
	Title        string
	Action       string
	ActionURL    string
	ConfirmLabel string
	KeyID        string
	Name         string
	Email        string
	Tier         string
}

type walletListData struct {
	Q       string
	Wallets []*walletView
}

type walletView struct {
	Address  string
	KeyIDs   []string
	TxHashes []string
	Keys     []APIKey
}

func serveAdminUI(w http.ResponseWriter, r *http.Request) {
	http.Redirect(w, r, "/keys", http.StatusSeeOther)
}

func listKeysUI(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()

	// The wallet map does not depend on the key list, so run its scan alongside
	// the key fetch rather than paying for both round trips back to back.
	type walletResult struct {
		byKey map[string]string
		err   error
	}
	walletCh := make(chan walletResult, 1)
	go func() {
		byKey, err := walletAddressByKey(ctx)
		walletCh <- walletResult{byKey: byKey, err: err}
	}()

	keys, err := getAllAPIKeys(ctx)
	if err != nil {
		renderLoadError(w, r, "Could not load keys", err)
		return
	}

	now := time.Now().UTC()
	extras, err := loadKeyExtras(ctx, keys, now)
	if err != nil {
		renderLoadError(w, r, "Could not load key details", err)
		return
	}

	wallet := <-walletCh
	if wallet.err != nil {
		renderLoadError(w, r, "Could not load wallet addresses", wallet.err)
		return
	}
	wallets := wallet.byKey

	enhanced := make([]enhancedKey, 0, len(keys))
	for _, key := range keys {
		if pending, ok := extras.pending[key.KeyID]; ok {
			key.PendingPlanChanges = pending
			earliest := time.Time{}
			for _, ch := range pending {
				if earliest.IsZero() || ch.EffectiveDate.Before(earliest) {
					earliest = ch.EffectiveDate
				}
			}
			if !earliest.IsZero() {
				key.NextBillingCycle = earliest
			}
		}

		monthlyUsage := extras.usage[key.KeyID]

		var quotaPercent int
		if key.MonthlyQuota > 0 {
			quotaPercent = int(float64(monthlyUsage) / float64(key.MonthlyQuota) * 100)
		}

		isExpired := !key.ExpiryDate.IsZero() && now.After(key.ExpiryDate)
		hasExpiry := !key.ExpiryDate.IsZero()
		daysUntil := 0
		if hasExpiry && !isExpired {
			daysUntil = int(key.ExpiryDate.Sub(now).Hours() / 24)
		}

		pendingCount := len(key.PendingPlanChanges)
		pendingTooltip := ""
		if pendingCount > 0 {
			var parts []string
			for _, ch := range key.PendingPlanChanges {
				typ := ch.ChangeType
				if typ == "" {
					typ = "change"
				}
				parts = append(parts, fmt.Sprintf("%s to %drpm / %d on %s", typ, ch.NewRateLimit, ch.NewMonthlyQuota, ch.EffectiveDate.UTC().Format("2006-01-02")))
			}
			pendingTooltip = strings.Join(parts, "\n")
		}

		nextCycleStr := ""
		if !key.NextBillingCycle.IsZero() {
			nextCycleStr = key.NextBillingCycle.UTC().Format("2006-01-02")
		}

		wallet := wallets[key.KeyID]
		enhanced = append(enhanced, enhancedKey{
			APIKey:          key,
			DaysUntilExpiry: daysUntil,
			HasExpiry:       hasExpiry,
			IsExpired:       isExpired,
			MonthlyUsage:    monthlyUsage,
			QuotaPercent:    quotaPercent,
			PendingCount:    pendingCount,
			PendingTooltip:  pendingTooltip,
			NextCycleStr:    nextCycleStr,
			CORSCount:       len(key.AllowedOrigins),
			WalletAddress:   wallet,
			WalletShort:     truncateMiddle(wallet, 12),
		})
	}

	stats := computeKeyStats(enhanced)
	filter := parseKeysFilter(r)

	filtered := enhanced[:0]
	for _, key := range enhanced {
		if keyMatchesFilter(key, filter) {
			filtered = append(filtered, key)
		}
	}
	sortEnhancedKeys(filtered, filter.Sort)

	pageKeys, totalPages, page := paginateKeys(filtered, filter.Page, keysPerPage)
	filter.Page = page
	returnTo := listPathFromRequest(r)
	flash, flashType := flashFromQuery(r)

	renderPage(w, http.StatusOK, "keys.html", uiPage{
		Title:     "Keys",
		Nav:       "keys",
		Flash:     flash,
		FlashType: flashType,
		ReturnTo:  returnTo,
		Data: keysPageData{
			Keys:          pageKeys,
			Stats:         stats,
			Filter:        filter,
			ReturnTo:      returnTo,
			FilteredCount: len(filtered),
			Page:          page,
			TotalPages:    totalPages,
			HasPrev:       page > 1,
			HasNext:       page < totalPages,
			PrevPage:      page - 1,
			NextPage:      page + 1,
		},
	})
}

func createKeyUI(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		renderPage(w, http.StatusOK, "create_key.html", uiPage{
			Title:    "Create key",
			Nav:      "keys",
			ReturnTo: "/keys",
			Breadcrumbs: []uiCrumb{
				{Label: "Keys", URL: "/keys"},
				{Label: "Create"},
			},
		})
		return
	}

	if err := r.ParseForm(); err != nil {
		renderError(w, http.StatusBadRequest, "Invalid form", err.Error())
		return
	}

	days := parseInt(r.FormValue("days"), 0)
	quotaRaw := strings.TrimSpace(r.FormValue("monthly_quota"))
	monthlyQuota := parseInt64(quotaRaw, 0)
	rateLimit := parseInt(r.FormValue("rate_limit"), 10)
	tier := r.FormValue("tier")
	if tier == "" {
		tier = "free"
	}

	input := KeyInput{
		Name:          r.FormValue("name"),
		Email:         r.FormValue("email"),
		MonthlyQuota:  monthlyQuota,
		RateLimit:     rateLimit,
		Tier:          tier,
		WalletAddress: strings.TrimSpace(r.FormValue("wallet_address")),
	}

	apiKey, err := createAPIKey(r.Context(), input)
	if err != nil {
		renderError(w, http.StatusInternalServerError, "Could not create key", err.Error())
		return
	}

	if days > 0 {
		apiKey.ExpiryDate = time.Now().UTC().Add(time.Duration(days) * 24 * time.Hour)
	} else {
		apiKey.ExpiryDate = time.Time{}
	}
	if quotaRaw == "0" {
		apiKey.MonthlyQuota = 0
	}
	storage := apiKey
	storage.Key = ""
	data, _ := json.Marshal(storage)
	if err := client.Set(r.Context(), "api_key:"+apiKey.KeyID, data, 0).Err(); err != nil {
		log.WithError(err).Error("Failed to update created key extras")
	}
	if input.WalletAddress != "" {
		if err := addKeyToWallet(r.Context(), input.WalletAddress, apiKey.KeyID); err != nil {
			log.WithError(err).Warn("Failed to associate wallet on create")
		}
	}

	emitAdmin(r, adminRecord{Action: "create", KeyID: apiKey.KeyID, Tier: apiKey.Tier, Wallet: input.WalletAddress})
	renderPage(w, http.StatusOK, "key_created.html", uiPage{
		Title:    "Key created",
		Nav:      "keys",
		ReturnTo: "/keys",
		Breadcrumbs: []uiCrumb{
			{Label: "Keys", URL: "/keys"},
			{Label: "Created"},
		},
		Data: keyCreatedData{APIKey: apiKey},
	})
}

func statsUI(w http.ResponseWriter, r *http.Request) {
	key := mux.Vars(r)["key"]
	returnTo := returnToFrom(r, "/keys")
	target := "/keys/" + key + "/edit?return_to=" + queryEscape(returnTo) + "#usage"
	http.Redirect(w, r, target, http.StatusFound)
}

func editKeyUI(w http.ResponseWriter, r *http.Request) {
	key := mux.Vars(r)["key"]
	returnTo := returnToFrom(r, "/keys")

	if r.Method == http.MethodPost {
		if err := r.ParseForm(); err != nil {
			renderError(w, http.StatusBadRequest, "Invalid form", err.Error())
			return
		}
		originalKey, err := getAPIKey(r.Context(), key)
		if err != nil {
			renderLoadError(w, r, "Could not load key", err)
			return
		}

		monthlyQuota := parseInt64(r.FormValue("monthly_quota"), 0)
		rateLimit := parseInt(r.FormValue("rate_limit"), 30)
		input := APIKey{
			Status:       r.FormValue("status"),
			RateLimit:    rateLimit,
			Name:         r.FormValue("name"),
			Email:        r.FormValue("email"),
			MonthlyQuota: monthlyQuota,
			Tier:         r.FormValue("tier"),
			KeyCreatedAt: originalKey.KeyCreatedAt,
		}

		expiryDate := r.FormValue("expiry_date")
		expiryTime := r.FormValue("expiry_time")
		if expiryDate != "" {
			if expiryTime != "" {
				parsedDateTime, err := time.Parse("2006-01-02 15:04", expiryDate+" "+expiryTime)
				if err == nil {
					input.ExpiryDate = parsedDateTime.UTC()
				} else {
					log.WithError(err).Warn("Failed to parse expiry date and time")
				}
			} else {
				parsedDate, err := time.Parse("2006-01-02", expiryDate)
				if err == nil {
					if !originalKey.ExpiryDate.IsZero() {
						originalTime := originalKey.ExpiryDate
						input.ExpiryDate = time.Date(
							parsedDate.Year(), parsedDate.Month(), parsedDate.Day(),
							originalTime.Hour(), originalTime.Minute(), originalTime.Second(),
							originalTime.Nanosecond(), time.UTC)
					} else {
						now := time.Now().UTC()
						input.ExpiryDate = time.Date(
							parsedDate.Year(), parsedDate.Month(), parsedDate.Day(),
							now.Hour(), now.Minute(), now.Second(), 0, time.UTC)
					}
				} else {
					log.WithError(err).Warn("Failed to parse expiry date")
				}
			}
		}

		walletAddress := strings.TrimSpace(r.FormValue("wallet_address"))
		oldWalletAddress, _ := getWalletForKey(r.Context(), key)
		if walletAddress != oldWalletAddress {
			if oldWalletAddress != "" {
				_ = client.SRem(r.Context(), "wallet_keys:"+oldWalletAddress, key).Err()
			}
			if walletAddress != "" {
				if err := client.SAdd(r.Context(), "wallet_keys:"+walletAddress, key).Err(); err != nil {
					log.WithError(err).Warn("Failed to update wallet_keys set")
				}
			}
		}

		if err := updateAPIKey(r.Context(), key, input); err != nil {
			renderError(w, http.StatusInternalServerError, "Could not save key", err.Error())
			return
		}

		emitAdmin(r, adminRecord{Action: "update", KeyID: key, Tier: input.Tier})
		http.Redirect(w, r, appendQuery("/keys/"+key+"/edit?return_to="+queryEscape(returnTo), "saved", "1"), http.StatusSeeOther)
		return
	}

	apiKey, err := getAPIKeyWithPendingChanges(r.Context(), key)
	if err != nil {
		renderLoadError(w, r, "Could not load key", err)
		return
	}
	walletAddress, _ := getWalletForKey(r.Context(), key)
	var expiryDateStr, expiryTimeStr string
	if !apiKey.ExpiryDate.IsZero() {
		expiryDateStr = apiKey.ExpiryDate.UTC().Format("2006-01-02")
		expiryTimeStr = apiKey.ExpiryDate.UTC().Format("15:04")
	}
	label := apiKey.Name
	if label == "" {
		label = displayKeyID(apiKey.KeyID)
	}
	now := time.Now().UTC()
	data := editKeyData{
		APIKey:        apiKey,
		WalletAddress: walletAddress,
		ExpiryDateStr: expiryDateStr,
		ExpiryTimeStr: expiryTimeStr,
	}
	if !apiKey.ExpiryDate.IsZero() {
		data.HasExpiry = true
		if now.After(apiKey.ExpiryDate) {
			data.IsExpired = true
		} else {
			data.DaysUntilExpiry = int(apiKey.ExpiryDate.Sub(now).Hours() / 24)
		}
	}
	if snap, err := loadUsageSnapshot(r.Context(), apiKey, now); err != nil {
		log.WithError(err).WithField("key_id", key).Warn("Could not load usage snapshot")
	} else {
		data.Snapshot = snap
	}
	// The day series is cheap (one MGET) so it always loads; cycles and minutes
	// are only fetched when the switcher asks for them.
	usage := r.URL.Query().Get("usage")
	switch usage {
	case "cycle", "minute":
	default:
		usage = "day"
	}
	data.Usage = usage
	data.Range = normalizeUsageRange(parseInt(r.URL.Query().Get("range"), 0))
	data.RangeOptions = usageDayRanges
	if rows, err := loadUsageSeries(r.Context(), apiKey, usage, now, data.Range); err != nil {
		log.WithError(err).WithField("key_id", key).Warn("Could not load usage series")
	} else {
		data.Series = rows
		data.SeriesMax = seriesMax(rows)
		data.SeriesTruncated = usage == "minute" && len(rows) == minuteSeriesLimit
	}
	flash, flashType := flashFromQuery(r)
	renderPage(w, http.StatusOK, "edit_key.html", uiPage{
		Title:     label,
		Nav:       "keys",
		Flash:     flash,
		FlashType: flashType,
		ReturnTo:  returnTo,
		Breadcrumbs: []uiCrumb{
			{Label: "Keys", URL: returnTo},
			{Label: label},
		},
		Data: data,
	})
}

func updateKeyCORSUI(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		renderError(w, http.StatusMethodNotAllowed, "Method not allowed", "Use POST to update CORS origins.")
		return
	}
	keyID := mux.Vars(r)["key"]
	if err := r.ParseForm(); err != nil {
		renderError(w, http.StatusBadRequest, "Invalid form", err.Error())
		return
	}
	returnTo := returnToFrom(r, "/keys")

	raw := r.FormValue("allowed_origins")
	var origins []string
	for _, line := range strings.Split(raw, "\n") {
		for _, part := range strings.Split(strings.TrimSpace(line), ",") {
			o := strings.TrimSpace(part)
			if o == "" {
				continue
			}
			if o == "*" || strings.Contains(o, "*") {
				renderError(w, http.StatusBadRequest, "Invalid origin", "Wildcard origins are not allowed.")
				return
			}
			if !strings.HasPrefix(o, "http://") && !strings.HasPrefix(o, "https://") {
				renderError(w, http.StatusBadRequest, "Invalid origin", "Origins must start with http:// or https://.")
				return
			}
			origins = append(origins, o)
		}
	}

	ctx := r.Context()
	apiKey, err := getAPIKey(ctx, keyID)
	if err != nil {
		renderError(w, http.StatusNotFound, "Key not found", "API key not found.")
		return
	}
	apiKey.AllowedOrigins = origins
	data, _ := json.Marshal(apiKey)
	if err := client.Set(ctx, "api_key:"+keyID, data, 0).Err(); err != nil {
		renderError(w, http.StatusInternalServerError, "Could not update CORS", err.Error())
		return
	}

	emitAdmin(r, adminRecord{Action: "cors_update", KeyID: keyID, Tier: apiKey.Tier})
	http.Redirect(w, r, appendQuery("/keys/"+keyID+"/edit?return_to="+queryEscape(returnTo), "cors", "1"), http.StatusSeeOther)
}

func confirmDeleteKeyUI(w http.ResponseWriter, r *http.Request) {
	keyID := mux.Vars(r)["key"]
	returnTo := returnToFrom(r, "/keys")
	apiKey, err := getAPIKey(r.Context(), keyID)
	if err != nil {
		renderError(w, http.StatusNotFound, "Key not found", err.Error())
		return
	}
	label := apiKey.Name
	if label == "" {
		label = apiKey.KeyID
	}
	renderPage(w, http.StatusOK, "confirm_key.html", uiPage{
		Title:    "Delete key",
		Nav:      "keys",
		ReturnTo: returnTo,
		Breadcrumbs: []uiCrumb{
			{Label: "Keys", URL: returnTo},
			{Label: label, URL: "/keys/" + keyID + "/edit?return_to=" + queryEscape(returnTo)},
			{Label: "Delete"},
		},
		Data: confirmKeyData{
			Title:        "Delete API key",
			Action:       "delete",
			ActionURL:    "/keys/" + keyID,
			ConfirmLabel: "Delete key",
			KeyID:        apiKey.KeyID,
			Name:         apiKey.Name,
			Email:        apiKey.Email,
			Tier:         apiKey.Tier,
		},
	})
}

func confirmRegenerateKeyUI(w http.ResponseWriter, r *http.Request) {
	keyID := mux.Vars(r)["key"]
	returnTo := returnToFrom(r, "/keys")
	apiKey, err := getAPIKey(r.Context(), keyID)
	if err != nil {
		renderError(w, http.StatusNotFound, "Key not found", err.Error())
		return
	}
	label := apiKey.Name
	if label == "" {
		label = apiKey.KeyID
	}
	renderPage(w, http.StatusOK, "confirm_key.html", uiPage{
		Title:    "Regenerate key",
		Nav:      "keys",
		ReturnTo: returnTo,
		Breadcrumbs: []uiCrumb{
			{Label: "Keys", URL: returnTo},
			{Label: label, URL: "/keys/" + keyID + "/edit?return_to=" + queryEscape(returnTo)},
			{Label: "Regenerate"},
		},
		Data: confirmKeyData{
			Title:        "Regenerate API key",
			Action:       "regenerate",
			ActionURL:    "/keys/" + keyID + "/regenerate",
			ConfirmLabel: "Regenerate key",
			KeyID:        apiKey.KeyID,
			Name:         apiKey.Name,
			Email:        apiKey.Email,
			Tier:         apiKey.Tier,
		},
	})
}

func regenerateKeyUI(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		confirmRegenerateKeyUI(w, r)
		return
	}
	keyID := mux.Vars(r)["key"]
	returnTo := returnToFrom(r, "/keys")
	ctx := r.Context()

	req, err := http.NewRequest("POST", "/api/keys/"+keyID+"/regenerate", nil)
	if err != nil {
		renderError(w, http.StatusInternalServerError, "Could not regenerate", err.Error())
		return
	}
	req = mux.SetURLVars(req, map[string]string{"key": keyID})
	rr := httptest.NewRecorder()
	http.HandlerFunc(regenerateKeyHandler).ServeHTTP(rr, req.WithContext(ctx))
	if rr.Code != http.StatusCreated {
		renderError(w, rr.Code, "Could not regenerate", rr.Body.String())
		return
	}

	var resp struct {
		APIKey
		Message string `json:"message"`
	}
	if err := json.NewDecoder(rr.Body).Decode(&resp); err != nil {
		renderError(w, http.StatusInternalServerError, "Could not parse response", err.Error())
		return
	}

	renderPage(w, http.StatusOK, "key_created.html", uiPage{
		Title:    "Key regenerated",
		Nav:      "keys",
		ReturnTo: returnTo,
		Breadcrumbs: []uiCrumb{
			{Label: "Keys", URL: returnTo},
			{Label: "Regenerated"},
		},
		Data: keyCreatedData{APIKey: resp.APIKey, Regenerated: true},
	})
}

func listWalletsUI(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	wallets, err := loadWallets(ctx)
	if err != nil {
		renderLoadError(w, r, "Could not load wallets", err)
		return
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if q != "" {
		ql := strings.ToLower(q)
		filtered := wallets[:0]
		for _, wallet := range wallets {
			if strings.Contains(strings.ToLower(wallet.Address), ql) {
				filtered = append(filtered, wallet)
			}
		}
		wallets = filtered
	}
	renderPage(w, http.StatusOK, "wallets.html", uiPage{
		Title: "Wallets",
		Nav:   "wallets",
		Data:  walletListData{Q: q, Wallets: wallets},
	})
}

func walletDetailUI(w http.ResponseWriter, r *http.Request) {
	walletAddress := mux.Vars(r)["wallet_address"]
	if walletAddress == "" {
		renderError(w, http.StatusBadRequest, "Missing wallet", "Wallet address is required.")
		return
	}
	ctx := r.Context()
	view := &walletView{Address: walletAddress}
	keyIDs, err := client.SMembers(ctx, "wallet_keys:"+walletAddress).Result()
	if err != nil {
		log.WithError(err).WithField("wallet", walletAddress).Error("Failed to get keys for wallet")
	} else {
		view.KeyIDs = keyIDs
		for _, keyID := range keyIDs {
			apiKey, err := getAPIKey(ctx, keyID)
			if err != nil {
				continue
			}
			view.Keys = append(view.Keys, apiKey)
		}
	}
	txHashes, err := client.SMembers(ctx, "wallet_txs:"+walletAddress).Result()
	if err != nil {
		log.WithError(err).WithField("wallet", walletAddress).Error("Failed to get transactions for wallet")
	} else {
		view.TxHashes = txHashes
	}
	sort.Slice(view.Keys, func(i, j int) bool {
		if view.Keys[i].Name != view.Keys[j].Name {
			return strings.ToLower(view.Keys[i].Name) < strings.ToLower(view.Keys[j].Name)
		}
		return view.Keys[i].KeyID < view.Keys[j].KeyID
	})
	sort.Strings(view.TxHashes)
	returnTo := "/wallets/" + walletAddress
	renderPage(w, http.StatusOK, "wallet_detail.html", uiPage{
		Title:    walletAddress,
		Nav:      "wallets",
		ReturnTo: returnTo,
		Breadcrumbs: []uiCrumb{
			{Label: "Wallets", URL: "/wallets"},
			{Label: walletAddress},
		},
		Data: view,
	})
}

func batchUpdateKeysUI(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	if r.Method != http.MethodPost {
		renderPage(w, http.StatusOK, "batch_update.html", uiPage{
			Title: "Batch update",
			Nav:   "batch",
		})
		return
	}

	if err := r.ParseForm(); err != nil {
		renderError(w, http.StatusBadRequest, "Invalid form", err.Error())
		return
	}

	tier := r.FormValue("tier")
	updateQuota := r.FormValue("update_quota") == "true"
	updateRateLimit := r.FormValue("update_rate_limit") == "true"
	var newQuota int64
	if updateQuota {
		raw := strings.TrimSpace(r.FormValue("monthly_quota"))
		if raw == "" {
			renderError(w, http.StatusBadRequest, "Invalid quota", "Enter a monthly quota (0 for unlimited).")
			return
		}
		newQuota = parseInt64(raw, -1)
		if newQuota < 0 {
			renderError(w, http.StatusBadRequest, "Invalid quota", "Monthly quota must be 0 or greater.")
			return
		}
	}
	var newRateLimit int
	if updateRateLimit {
		newRateLimit = parseInt(r.FormValue("rate_limit"), 0)
		if newRateLimit <= 0 {
			renderError(w, http.StatusBadRequest, "Invalid rate limit", "Rate limit must be greater than 0.")
			return
		}
	}

	confirmed := r.FormValue("confirmed") == "true"
	keys, err := getAllAPIKeys(ctx)
	if err != nil {
		renderLoadError(w, r, "Could not load keys", err)
		return
	}
	affectedKeys := keysForBatchUpdate(keys, tier)
	if len(affectedKeys) == 0 {
		renderError(w, http.StatusNotFound, "No keys", "No keys found for this tier.")
		return
	}
	if !updateQuota && !updateRateLimit {
		renderError(w, http.StatusBadRequest, "Nothing to update", "Select quota and/or rate limit.")
		return
	}

	if !confirmed {
		renderPage(w, http.StatusOK, "batch_update_confirm.html", uiPage{
			Title: "Confirm batch update",
			Nav:   "batch",
			Breadcrumbs: []uiCrumb{
				{Label: "Batch update", URL: "/batch-update"},
				{Label: "Confirm"},
			},
			Data: batchConfirmData{
				Tier:            tier,
				UpdateQuota:     updateQuota,
				NewQuota:        newQuota,
				UpdateRateLimit: updateRateLimit,
				NewRateLimit:    newRateLimit,
				AffectedKeys:    affectedKeys,
				KeyCount:        len(affectedKeys),
			},
		})
		return
	}

	updatedCount := 0
	for _, key := range affectedKeys {
		updatedKey := key
		if updateQuota {
			updatedKey.MonthlyQuota = newQuota
		}
		if updateRateLimit {
			updatedKey.RateLimit = newRateLimit
		}
		if err := updateAPIKey(ctx, key.KeyID, updatedKey); err != nil {
			log.WithError(err).WithField("key_id", key.KeyID).Error("Failed to update key in batch operation")
			continue
		}
		emitAdmin(r, adminRecord{Action: "batch_update", KeyID: key.KeyID, Tier: updatedKey.Tier})
		updatedCount++
	}
	http.Redirect(w, r, "/keys?batch_updated="+strconv.Itoa(updatedCount), http.StatusSeeOther)
}

func keysForBatchUpdate(keys []APIKey, tier string) []APIKey {
	var out []APIKey
	for _, key := range keys {
		if key.Tier == tier {
			out = append(out, key)
		}
	}
	return out
}

func walletAddressByKey(ctx context.Context) (map[string]string, error) {
	redisKeys, err := scanKeys(ctx, "wallet_keys:*")
	if err != nil {
		return nil, err
	}
	out := make(map[string]string, len(redisKeys))
	if len(redisKeys) == 0 {
		return out, nil
	}

	pipe := client.Pipeline()
	cmds := make([]*redis.StringSliceCmd, len(redisKeys))
	for i, redisKey := range redisKeys {
		cmds[i] = pipe.SMembers(ctx, redisKey)
	}
	if _, err := pipe.Exec(ctx); err != nil && err != redis.Nil {
		return nil, err
	}

	for i, cmd := range cmds {
		members, err := cmd.Result()
		if err != nil {
			continue
		}
		addr := strings.TrimPrefix(redisKeys[i], "wallet_keys:")
		for _, keyID := range members {
			out[keyID] = addr
		}
	}
	return out, nil
}

// keyExtras holds the per-key data the list view needs on top of the keys themselves.
type keyExtras struct {
	pending map[string][]PendingPlanChange
	usage   map[string]int64
}

// loadKeyExtras fetches pending plan changes and current-cycle usage for every
// key in one pipeline, so the cost stays at a single round trip regardless of
// how many keys exist.
func loadKeyExtras(ctx context.Context, keys []APIKey, now time.Time) (keyExtras, error) {
	out := keyExtras{
		pending: make(map[string][]PendingPlanChange, len(keys)),
		usage:   make(map[string]int64, len(keys)),
	}
	if len(keys) == 0 {
		return out, nil
	}

	pipe := client.Pipeline()
	pendingCmds := make([]*redis.StringSliceCmd, len(keys))
	usageCmds := make([]*redis.StringCmd, len(keys))
	for i, key := range keys {
		pendingCmds[i] = pipe.LRange(ctx, "pending_plan_changes:"+key.KeyID, 0, -1)
		if start := billingCycleStart(key.KeyCreatedAt, now); !start.IsZero() {
			usageCmds[i] = pipe.Get(ctx, fmt.Sprintf("usage_month:%s:%s", key.KeyID, start.Format("2006-01-02")))
		}
	}
	if _, err := pipe.Exec(ctx); err != nil && err != redis.Nil {
		return keyExtras{}, err
	}

	for i, key := range keys {
		if entries, err := pendingCmds[i].Result(); err == nil {
			var changes []PendingPlanChange
			for _, raw := range entries {
				var ch PendingPlanChange
				if json.Unmarshal([]byte(raw), &ch) != nil {
					continue
				}
				changes = append(changes, ch)
			}
			if len(changes) > 0 {
				out.pending[key.KeyID] = changes
			}
		}
		if cmd := usageCmds[i]; cmd != nil {
			if used, err := cmd.Int64(); err == nil {
				out.usage[key.KeyID] = used
			}
		}
	}
	return out, nil
}

func loadWallets(ctx context.Context) ([]*walletView, error) {
	keySetNames, err := scanKeys(ctx, "wallet_keys:*")
	if err != nil {
		return nil, err
	}
	txSetNames, err := scanKeys(ctx, "wallet_txs:*")
	if err != nil {
		return nil, err
	}

	// Read every wallet's key set and tx set in a single round trip.
	pipe := client.Pipeline()
	keyCmds := make([]*redis.StringSliceCmd, len(keySetNames))
	for i, name := range keySetNames {
		keyCmds[i] = pipe.SMembers(ctx, name)
	}
	txCmds := make([]*redis.StringSliceCmd, len(txSetNames))
	for i, name := range txSetNames {
		txCmds[i] = pipe.SMembers(ctx, name)
	}
	if _, err := pipe.Exec(ctx); err != nil && err != redis.Nil {
		return nil, err
	}

	wallets := map[string]*walletView{}
	walletFor := func(addr string) *walletView {
		if wallets[addr] == nil {
			wallets[addr] = &walletView{Address: addr}
		}
		return wallets[addr]
	}
	for i, cmd := range keyCmds {
		keyIDs, err := cmd.Result()
		if err != nil {
			continue
		}
		walletFor(strings.TrimPrefix(keySetNames[i], "wallet_keys:")).KeyIDs = keyIDs
	}
	for i, cmd := range txCmds {
		txHashes, err := cmd.Result()
		if err != nil {
			continue
		}
		walletFor(strings.TrimPrefix(txSetNames[i], "wallet_txs:")).TxHashes = txHashes
	}
	out := make([]*walletView, 0, len(wallets))
	for _, w := range wallets {
		out = append(out, w)
	}
	sortWalletViews(out)
	return out, nil
}

func sortWalletViews(wallets []*walletView) {
	sort.Slice(wallets, func(i, j int) bool {
		return wallets[i].Address < wallets[j].Address
	})
}
