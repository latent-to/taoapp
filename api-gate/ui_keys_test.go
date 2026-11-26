package main

import (
	"testing"
	"time"
)

func TestKeyMatchesFilter(t *testing.T) {
	t.Parallel()
	key := enhancedKey{
		APIKey:        APIKey{KeyID: "key_abc", Name: "Acme", Email: "ops@acme.test", Tier: "standard", Status: "active"},
		IsExpired:     false,
		QuotaPercent:  80,
		WalletAddress: "5Fwallet",
	}
	if !keyMatchesFilter(key, keysFilter{Q: "acme"}) {
		t.Fatal("expected name match")
	}
	if keyMatchesFilter(key, keysFilter{Tier: "free"}) {
		t.Fatal("tier should not match")
	}
	if !keyMatchesFilter(key, keysFilter{Q: "5FWALLET"}) {
		t.Fatal("expected case-insensitive wallet match")
	}
	if keyMatchesFilter(key, keysFilter{Q: "nothing"}) {
		t.Fatal("unrelated query should not match")
	}
	expired := key
	expired.IsExpired = true
	if keyMatchesFilter(expired, keysFilter{Status: "active"}) {
		t.Fatal("expired active key should not match active filter")
	}
	if !keyMatchesFilter(expired, keysFilter{Status: "expired"}) {
		t.Fatal("expected expired match")
	}
}

func TestSortAndPaginate(t *testing.T) {
	t.Parallel()
	now := time.Now().UTC()
	keys := []enhancedKey{
		{APIKey: APIKey{Name: "b", KeyCreatedAt: now.Add(-2 * time.Hour), MonthlyQuota: 1000}, QuotaPercent: 10, MonthlyUsage: 100},
		{APIKey: APIKey{Name: "a", KeyCreatedAt: now.Add(-time.Hour), MonthlyQuota: 1000}, QuotaPercent: 90, MonthlyUsage: 900},
		{APIKey: APIKey{Name: "unlimited", KeyCreatedAt: now.Add(-3 * time.Hour), MonthlyQuota: 0}, QuotaPercent: 0, MonthlyUsage: 5000},
	}
	sortEnhancedKeys(keys, "name")
	if keys[0].Name != "a" {
		t.Fatalf("name sort: %+v", keys)
	}
	sortEnhancedKeys(keys, "usage")
	if keys[0].Name != "unlimited" || keys[0].MonthlyUsage != 5000 {
		t.Fatalf("usage sort should rank by MonthlyUsage: %+v", keys)
	}
	page, pages, p := paginateKeys(keys, 1, 1)
	if len(page) != 1 || pages != 3 || p != 1 {
		t.Fatalf("page=%d pages=%d n=%d", p, pages, len(page))
	}
}

func TestPresetForTier(t *testing.T) {
	t.Parallel()
	free := presetForTier("free")
	if free.RateLimit != 10 || free.MonthlyQuota != 15000 {
		t.Fatalf("free: %+v", free)
	}
	std := presetForTier("standard")
	if std.RateLimit != 75 || std.MonthlyQuota != 75000 {
		t.Fatalf("standard: %+v", std)
	}
	prem := presetForTier("premium")
	if prem.RateLimit != 300 || prem.MonthlyQuota != 600000 {
		t.Fatalf("premium: %+v", prem)
	}
	unknown := presetForTier("")
	if unknown != free {
		t.Fatalf("unknown: %+v", unknown)
	}
}

func TestBillingCycleStart(t *testing.T) {
	t.Parallel()
	created := time.Date(2026, 1, 15, 0, 0, 0, 0, time.UTC)
	now := time.Date(2026, 3, 15, 0, 0, 0, 0, time.UTC)
	got := billingCycleStart(created, now)
	// 59 days → 1×30-day period, matching proxy/dashboard (not calendar 15 Mar).
	want := time.Date(2026, 2, 15, 0, 0, 0, 0, time.UTC)
	if !got.Equal(want) {
		t.Fatalf("got %s want %s", got, want)
	}
}

func TestMapToSortedCounts(t *testing.T) {
	t.Parallel()
	rows := mapToSortedCounts(map[string]int64{"c": 1, "a": 2, "b": 3}, true, 2)
	if len(rows) != 2 || rows[0].Label != "c" || rows[1].Label != "b" {
		t.Fatalf("%+v", rows)
	}
}

func TestComputeKeyStats(t *testing.T) {
	t.Parallel()
	stats := computeKeyStats([]enhancedKey{
		{APIKey: APIKey{Tier: "free", Status: "active"}},
		{APIKey: APIKey{Tier: "premium", Status: "inactive"}, IsExpired: true},
		{APIKey: APIKey{Tier: "standard", Status: "active"}, IsExpired: true},
	})
	if stats.Total != 3 || stats.Free != 1 || stats.Premium != 1 || stats.Standard != 1 || stats.Active != 1 || stats.Inactive != 1 || stats.Expired != 2 {
		t.Fatalf("%+v", stats)
	}
}

func TestDisplayKeyID(t *testing.T) {
	t.Parallel()
	if got := displayKeyID("key_ab12cd34ef56"); got != "ab12cd34ef56" {
		t.Fatalf("got %q", got)
	}
	if got := displayKeyID("legacy"); got != "legacy" {
		t.Fatalf("non-prefixed: %q", got)
	}
}

func TestKeyHealth(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 3, 1, 0, 0, 0, 0, time.UTC)
	if keyHealth("active", time.Time{}, now) != "active" {
		t.Fatal("active")
	}
	if keyHealth("inactive", time.Time{}, now) != "inactive" {
		t.Fatal("inactive")
	}
	if keyHealth("active", now.Add(-time.Hour), now) != "expired" {
		t.Fatal("expired wins")
	}
	expired := enhancedKey{APIKey: APIKey{Status: "active", ExpiryDate: time.Now().UTC().Add(-time.Hour)}}
	if expired.Health() != "expired" {
		t.Fatal("Health expired")
	}
	active := enhancedKey{APIKey: APIKey{Status: "active"}}
	if active.Health() != "active" {
		t.Fatal("Health active")
	}
}

func TestUsageDayAndCycleKeys(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 3, 10, 12, 0, 0, 0, time.UTC)
	days := usageDayRedisKeys("key_ab", now, 7)
	if len(days) != 7 || days[0] != "usage_day:key_ab:2026-03-10" || days[6] != "usage_day:key_ab:2026-03-04" {
		t.Fatalf("%v", days)
	}
	oversized := usageDayRedisKeys("key_ab", now, 1_000_000)
	if len(oversized) != 7 {
		t.Fatalf("oversized n allocated %d keys", len(oversized))
	}
	created := time.Date(2026, 1, 20, 0, 0, 0, 0, time.UTC)
	cycles := usageCycleRedisKeys("key_ab", created, now, 6)
	if len(cycles) != 2 || cycles[0] != "usage_month:key_ab:2026-02-20" || cycles[1] != "usage_month:key_ab:2026-01-20" {
		t.Fatalf("%v", cycles)
	}
	firstCycle := usageCycleRedisKeys("key_ab", created, time.Date(2026, 1, 25, 0, 0, 0, 0, time.UTC), 12)
	if len(firstCycle) != 1 || firstCycle[0] != "usage_month:key_ab:2026-01-20" {
		t.Fatalf("first cycle: %v", firstCycle)
	}
	if usageCycleRedisKeys("key_ab", time.Time{}, now, 6) != nil {
		t.Fatal("zero created")
	}
}

func TestNormalizeUsageRange(t *testing.T) {
	t.Parallel()
	for _, days := range usageDayRanges {
		if got := normalizeUsageRange(days); got != days {
			t.Fatalf("allowed range %d became %d", days, got)
		}
	}
	if got := normalizeUsageRange(0); got != 7 {
		t.Fatalf("missing range = %d, want the 7 day default", got)
	}
	if got := normalizeUsageRange(9999); got != 7 {
		t.Fatalf("out of range = %d, want the 7 day default", got)
	}
}

func TestSeriesMax(t *testing.T) {
	t.Parallel()
	if seriesMax(nil) != 0 {
		t.Fatal("empty")
	}
	if seriesMax([]namedCount{{Count: 3}, {Count: 9}, {Count: 1}}) != 9 {
		t.Fatal("max")
	}
}
