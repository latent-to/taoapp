package main

import (
	"sort"
	"strings"
	"time"
)

type enhancedKey struct {
	APIKey
	DaysUntilExpiry int
	HasExpiry       bool
	IsExpired       bool
	MonthlyUsage    int64
	QuotaPercent    int
	PendingCount    int
	PendingTooltip  string
	NextCycleStr    string
	CORSCount       int
	WalletAddress   string
	WalletShort     string
}

func displayKeyID(id string) string {
	return strings.TrimPrefix(id, "key_")
}

func keyHealth(status string, expiry time.Time, now time.Time) string {
	if !expiry.IsZero() && now.After(expiry) {
		return "expired"
	}
	if status != "active" {
		return "inactive"
	}
	return "active"
}

func (k enhancedKey) Health() string {
	return keyHealth(k.Status, k.ExpiryDate, time.Now().UTC())
}

func (f keysFilter) HasFilters() bool {
	return f.Q != "" || f.Tier != "" || f.Status != ""
}

func (f keysFilter) SortURL(sort string) string {
	return keysFilter{Q: f.Q, Tier: f.Tier, Status: f.Status, Sort: sort}.query(1)
}

func (f keysFilter) AriaSort(col string) string {
	if f.Sort == col || (col == "created" && (f.Sort == "" || f.Sort == "created")) {
		if col == "name" {
			return "ascending"
		}
		return "descending"
	}
	return ""
}

type keyStatsTotals struct {
	Total    int
	Free     int
	Standard int
	Premium  int
	Other    int
	Active   int
	Inactive int
	Expired  int
}

type namedCount struct {
	Label string
	Count int64
}

// billingCycleStart is the same 30-day-hour cycle the proxy and dashboard
// usage_this_month meter already use. Do not switch this to calendar months.
func billingCycleStart(created, now time.Time) time.Time {
	monthsSinceCreation := int(now.Sub(created).Hours() / (24 * 30))
	return created.AddDate(0, monthsSinceCreation, 0)
}

func computeKeyStats(keys []enhancedKey) keyStatsTotals {
	var stats keyStatsTotals
	stats.Total = len(keys)
	for _, key := range keys {
		switch key.Tier {
		case "free":
			stats.Free++
		case "standard":
			stats.Standard++
		case "premium":
			stats.Premium++
		default:
			stats.Other++
		}
		if key.Status == "active" && !key.IsExpired {
			stats.Active++
		} else if key.Status != "active" {
			stats.Inactive++
		}
		if key.IsExpired {
			stats.Expired++
		}
	}
	return stats
}

func keyMatchesFilter(key enhancedKey, f keysFilter) bool {
	if f.Tier != "" && key.Tier != f.Tier {
		return false
	}
	switch f.Status {
	case "active":
		if key.Status != "active" || key.IsExpired {
			return false
		}
	case "inactive":
		if key.Status == "active" {
			return false
		}
	case "expired":
		if !key.IsExpired {
			return false
		}
	}
	if f.Q != "" {
		q := strings.ToLower(f.Q)
		hay := strings.ToLower(strings.Join([]string{key.KeyID, key.Name, key.Email, key.WalletAddress}, " "))
		if !strings.Contains(hay, q) {
			return false
		}
	}
	return true
}

func sortEnhancedKeys(keys []enhancedKey, sortBy string) {
	sort.SliceStable(keys, func(i, j int) bool {
		a, b := keys[i], keys[j]
		switch sortBy {
		case "usage":
			if a.MonthlyUsage == b.MonthlyUsage {
				return a.KeyCreatedAt.After(b.KeyCreatedAt)
			}
			return a.MonthlyUsage > b.MonthlyUsage
		case "expiry":
			if a.IsExpired != b.IsExpired {
				return a.IsExpired
			}
			if a.HasExpiry != b.HasExpiry {
				return a.HasExpiry
			}
			if a.HasExpiry && b.HasExpiry {
				return a.ExpiryDate.Before(b.ExpiryDate)
			}
			return a.KeyCreatedAt.After(b.KeyCreatedAt)
		case "name":
			an := strings.ToLower(a.Name)
			bn := strings.ToLower(b.Name)
			if an == bn {
				return a.KeyCreatedAt.After(b.KeyCreatedAt)
			}
			return an < bn
		default:
			return a.KeyCreatedAt.After(b.KeyCreatedAt)
		}
	})
}

func paginateKeys(keys []enhancedKey, page, perPage int) (slice []enhancedKey, totalPages, outPage int) {
	if perPage < 1 {
		perPage = 50
	}
	n := len(keys)
	totalPages = (n + perPage - 1) / perPage
	if totalPages < 1 {
		totalPages = 1
	}
	outPage = page
	if outPage < 1 {
		outPage = 1
	}
	if outPage > totalPages {
		outPage = totalPages
	}
	start := (outPage - 1) * perPage
	if start >= n {
		return nil, totalPages, outPage
	}
	end := start + perPage
	if end > n {
		end = n
	}
	return keys[start:end], totalPages, outPage
}

func mapToSortedCounts(m map[string]int64, descending bool, limit int) []namedCount {
	rows := make([]namedCount, 0, len(m))
	for k, v := range m {
		rows = append(rows, namedCount{Label: k, Count: v})
	}
	sort.Slice(rows, func(i, j int) bool {
		if descending {
			return rows[i].Label > rows[j].Label
		}
		return rows[i].Label < rows[j].Label
	})
	if limit > 0 && len(rows) > limit {
		if descending {
			rows = rows[:limit]
		} else {
			rows = rows[len(rows)-limit:]
		}
	}
	return rows
}
