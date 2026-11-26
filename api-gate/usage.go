package main

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"
	log "github.com/sirupsen/logrus"
)

type usageSnapshot struct {
	Total        int64
	Daily        int64
	Monthly      int64
	CurrentDay   string
	CurrentMonth string
	QuotaPercent int
	HasQuota     bool
	CycleStart   time.Time
}

const (
	defaultUsageDays = 7
	maxUsageDays     = 90
)

func usageDayRedisKeys(keyID string, now time.Time, n int) []string {
	if n <= 0 || n > maxUsageDays {
		n = defaultUsageDays
	}
	keys := make([]string, 0, maxUsageDays)
	for i := 0; i < n; i++ {
		keys = append(keys, fmt.Sprintf("usage_day:%s:%s", keyID, now.AddDate(0, 0, -i).Format("2006-01-02")))
	}
	return keys
}

// usageCycleRedisKeys returns the Redis keys the proxy writes for billing cycles.
// i=0 is the live cycle (same suffix as billingCycleStart). Stops at the
// creation cycle so we do not query dates before the key existed.
func usageCycleRedisKeys(keyID string, created, now time.Time, n int) []string {
	if created.IsZero() || n <= 0 {
		return nil
	}
	months := int(now.Sub(created).Hours() / (24 * 30))
	if months < 0 {
		months = 0
	}
	count := months + 1
	if count > n {
		count = n
	}
	keys := make([]string, count)
	for i := 0; i < count; i++ {
		start := created.AddDate(0, months-i, 0)
		keys[i] = fmt.Sprintf("usage_month:%s:%s", keyID, start.Format("2006-01-02"))
	}
	return keys
}

func usageKeyLabel(redisKey string) string {
	if colon := strings.LastIndex(redisKey, ":"); colon >= 0 && colon+1 < len(redisKey) {
		return redisKey[colon+1:]
	}
	return redisKey
}

func seriesMax(rows []namedCount) int64 {
	var m int64
	for _, row := range rows {
		if row.Count > m {
			m = row.Count
		}
	}
	return m
}

func loadUsageSnapshot(ctx context.Context, key APIKey, now time.Time) (usageSnapshot, error) {
	out := usageSnapshot{
		CurrentDay: now.Format("2006-01-02"),
		HasQuota:   key.MonthlyQuota > 0,
		CycleStart: billingCycleStart(key.KeyCreatedAt, now),
	}
	if !out.CycleStart.IsZero() {
		out.CurrentMonth = out.CycleStart.Format("2006-01-02")
	}

	pipe := client.Pipeline()
	totalCmd := pipe.Get(ctx, "usage_total:"+key.KeyID)
	dayCmd := pipe.Get(ctx, fmt.Sprintf("usage_day:%s:%s", key.KeyID, out.CurrentDay))
	var monthCmd *redis.StringCmd
	if out.CurrentMonth != "" {
		monthCmd = pipe.Get(ctx, fmt.Sprintf("usage_month:%s:%s", key.KeyID, out.CurrentMonth))
	}
	if _, err := pipe.Exec(ctx); err != nil && err != redis.Nil {
		return out, err
	}
	if n, err := totalCmd.Int64(); err == nil {
		out.Total = n
	}
	if n, err := dayCmd.Int64(); err == nil {
		out.Daily = n
	}
	if monthCmd != nil {
		if n, err := monthCmd.Int64(); err == nil {
			out.Monthly = n
		}
	}
	if out.HasQuota {
		out.QuotaPercent = int(float64(out.Monthly) / float64(key.MonthlyQuota) * 100)
	}
	return out, nil
}

// usageDayRanges are the day-count options offered by the key page switcher.
var usageDayRanges = []int{7, 30, 90}

// normalizeUsageRange clamps an arbitrary range to one of usageDayRanges.
func normalizeUsageRange(days int) int {
	for _, allowed := range usageDayRanges {
		if days == allowed {
			return allowed
		}
	}
	return defaultUsageDays
}

// minuteSeriesLimit caps the per-minute chart so a busy key does not render
// 1440 bars. Buckets only exist for minutes that saw traffic.
const minuteSeriesLimit = 240

func loadUsageSeries(ctx context.Context, key APIKey, series string, now time.Time, days int) ([]namedCount, error) {
	switch series {
	case "day":
		return loadNamedCounters(ctx, usageDayRedisKeys(key.KeyID, now, normalizeUsageRange(days)))
	case "cycle":
		return loadNamedCounters(ctx, usageCycleRedisKeys(key.KeyID, key.KeyCreatedAt, now, 12))
	case "minute":
		return loadMinuteSeries(ctx, key.KeyID, now)
	default:
		return nil, nil
	}
}

func loadNamedCounters(ctx context.Context, redisKeys []string) ([]namedCount, error) {
	if len(redisKeys) == 0 {
		return nil, nil
	}
	vals, err := client.MGet(ctx, redisKeys...).Result()
	if err != nil && err != redis.Nil {
		return nil, err
	}
	rows := make([]namedCount, 0, len(redisKeys))
	for i, key := range redisKeys {
		var n int64
		if i < len(vals) {
			if parsed, ok := parseCounter(vals[i]); ok {
				n = parsed
			}
		}
		rows = append(rows, namedCount{Label: usageKeyLabel(key), Count: n})
	}
	return rows, nil
}

func minuteBucketKeys(ctx context.Context, keyID string, now time.Time) []string {
	ratePrefix := fmt.Sprintf("rate:%s:", keyID)
	today, err := scanKeys(ctx, fmt.Sprintf("%s%s-*", ratePrefix, now.Format("2006-01-02")))
	if err != nil {
		log.WithError(err).Error("Failed to list minute buckets")
	}
	yesterday, err := scanKeys(ctx, fmt.Sprintf("%s%s-*", ratePrefix, now.AddDate(0, 0, -1).Format("2006-01-02")))
	if err != nil {
		log.WithError(err).Error("Failed to list minute buckets")
	}
	cutoff := now.AddDate(0, 0, -1)
	out := append([]string{}, today...)
	for _, rateKey := range yesterday {
		keyTime, parseErr := time.Parse("2006-01-02-15-04", strings.TrimPrefix(rateKey, ratePrefix))
		if parseErr == nil && keyTime.After(cutoff) {
			out = append(out, rateKey)
		}
	}
	return out
}

func loadMinuteSeries(ctx context.Context, keyID string, now time.Time) ([]namedCount, error) {
	ratePrefix := fmt.Sprintf("rate:%s:", keyID)
	minuteKeys := minuteBucketKeys(ctx, keyID, now)
	if len(minuteKeys) == 0 {
		return nil, nil
	}

	vals, err := client.MGet(ctx, minuteKeys...).Result()
	if err != nil && err != redis.Nil {
		return nil, err
	}
	m := make(map[string]int64, len(minuteKeys))
	for i, rateKey := range minuteKeys {
		if i < len(vals) {
			if n, ok := parseCounter(vals[i]); ok {
				m[strings.TrimPrefix(rateKey, ratePrefix)] = n
			}
		}
	}
	return mapToSortedCounts(m, true, minuteSeriesLimit), nil
}
