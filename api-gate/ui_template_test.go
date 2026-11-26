package main

import (
	"bytes"
	"testing"
	"time"
)

func TestUITemplatesExecute(t *testing.T) {
	now := time.Now().UTC()
	pages := []struct {
		name string
		page uiPage
	}{
		{"keys.html", uiPage{Title: "Keys", Nav: "keys", Data: keysPageData{
			Filter: keysFilter{Sort: "created"}, Stats: keyStatsTotals{Total: 1}, Page: 1, TotalPages: 1,
			Keys: []enhancedKey{{APIKey: APIKey{KeyID: "key_1", Status: "active", Tier: "free", KeyCreatedAt: now}, QuotaPercent: 10}},
		}}},
		{"create_key.html", uiPage{Title: "Create", Nav: "keys", ReturnTo: "/keys"}},
		{"edit_key.html", uiPage{Title: "Edit", Nav: "keys", ReturnTo: "/keys", Data: editKeyData{
			APIKey: APIKey{KeyID: "key_1", Status: "active", Tier: "free"},
			Usage:  "day", Range: 7, RangeOptions: usageDayRanges,
			Series: []namedCount{{Label: "2026-09-21", Count: 5}}, SeriesMax: 5,
		}}},
		{"edit_key.html", uiPage{Title: "Edit minutes", Nav: "keys", ReturnTo: "/keys", Data: editKeyData{
			APIKey: APIKey{KeyID: "key_1", Status: "active", Tier: "free"},
			Usage:  "minute", Range: 7, RangeOptions: usageDayRanges,
			Series: []namedCount{{Label: "2026-09-21-13-45", Count: 5}}, SeriesMax: 5,
			SeriesTruncated: true,
		}}},
		{"key_created.html", uiPage{Title: "Created", Nav: "keys", ReturnTo: "/keys", Data: keyCreatedData{APIKey: APIKey{Key: "secret", KeyID: "key_1", KeyCreatedAt: now}}}},
		{"confirm_key.html", uiPage{Title: "Delete", Nav: "keys", ReturnTo: "/keys", Data: confirmKeyData{Title: "Delete", Action: "delete", ActionURL: "/keys/key_1", ConfirmLabel: "Delete", KeyID: "key_1"}}},
		{"wallets.html", uiPage{Title: "Wallets", Nav: "wallets", Data: walletListData{Wallets: []*walletView{{Address: "5Fabc"}}}}},
		{"wallet_detail.html", uiPage{Title: "5Fabc", Nav: "wallets", ReturnTo: "/wallets/5Fabc", Data: &walletView{Address: "5Fabc", Keys: []APIKey{{KeyID: "key_1", Status: "active", KeyCreatedAt: now}}, TxHashes: []string{"0xabc"}}}},
		{"batch_update.html", uiPage{Title: "Batch", Nav: "batch"}},
		{"batch_update_confirm.html", uiPage{Title: "Confirm", Nav: "batch", Data: batchConfirmData{
			Tier: "free", UpdateQuota: true, KeyCount: 1, AffectedKeys: []APIKey{{KeyID: "key_1"}},
		}}},
		{"error.html", uiPage{Title: "Error", Nav: "keys", Flash: "nope", FlashType: "danger"}},
	}

	for _, tc := range pages {
		t.Run(tc.name, func(t *testing.T) {
			tmpl, err := parseUITemplate(tc.name)
			if err != nil {
				t.Fatal(err)
			}
			var buf bytes.Buffer
			if err := tmpl.ExecuteTemplate(&buf, "layout", tc.page); err != nil {
				t.Fatal(err)
			}
			if buf.Len() < 100 {
				t.Fatalf("short output: %s", buf.String())
			}
		})
	}
}
