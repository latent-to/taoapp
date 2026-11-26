package main

import (
	"encoding/json"
	"os"
	"regexp"
	"strings"

	log "github.com/sirupsen/logrus"
)

// Config holds runtime configuration for the API gateway
type Config struct {
	// Path prefixes that free-tier API keys are not allowed to access
	FreeTierBlockedPaths []string `json:"free_tier_blocked_paths"`
	// Optional root prefix that is present in incoming request paths (e.g. "/api/beta").
	// Deprecated: superseded by APIRootPrefixes; still honored for old config files.
	APIRootPrefix string `json:"api_root_prefix"`
	// Root prefixes that may be present in incoming request paths
	// (e.g. "/api/beta", "/api/v1"). Each is stripped before matching
	// FreeTierBlockedPaths, so one blocklist entry covers every namespace.
	APIRootPrefixes []string `json:"api_root_prefixes"`
	// Full request paths (namespace included, e.g. "/api/v1/subnets/ohlc")
	// that GET requests may reach without an API key. Matched exactly, so
	// "/api/v1/subnets/ohlc" does not open the paid "/api/beta/subnets/ohlc".
	// Omitted from the file: the built-in defaults apply; "[]": no public paths.
	PublicPaths []string `json:"public_paths"`
	// Requests per minute per client IP on public paths (default 60).
	PublicRateLimit int `json:"public_rate_limit"`
}

const defaultPublicRateLimit = 60

// defaultPublicPaths are the chart endpoints the TAO.app wallet extension
// reads without an API key (GitHub issue #1649).
var defaultPublicPaths = []string{
	"/api/v1/portfolio/history",
	"/api/v1/subnets/ohlc",
}

// publicPaths returns the configured allowlist, or the built-in defaults when
// the config file predates the field (nil); an explicit empty list disables
// anonymous access entirely.
func (c Config) publicPaths() []string {
	if c.PublicPaths == nil {
		return defaultPublicPaths
	}
	return c.PublicPaths
}

// publicRateLimit returns the per-IP per-minute limit for public paths,
// falling back to the default when unset or invalid.
func (c Config) publicRateLimit() int {
	if c.PublicRateLimit <= 0 {
		return defaultPublicRateLimit
	}
	return c.PublicRateLimit
}

// defaultRootPrefixes are always stripped, even under legacy config files
// that predate APIRootPrefixes — otherwise a config carrying only
// api_root_prefix: "/api/beta" would leave /api/v1 paths unstripped and let
// free-tier keys through the path blocklist.
var defaultRootPrefixes = []string{"/api/beta", "/api/v1"}

// rootPrefixes returns the union of the built-in root prefixes, the
// configured list, and the legacy single-prefix field.
func (c Config) rootPrefixes() []string {
	prefixes := make([]string, 0, len(defaultRootPrefixes)+len(c.APIRootPrefixes)+1)
	seen := make(map[string]bool)
	for _, group := range [][]string{defaultRootPrefixes, c.APIRootPrefixes, {c.APIRootPrefix}} {
		for _, p := range group {
			if p != "" && !seen[p] {
				seen[p] = true
				prefixes = append(prefixes, p)
			}
		}
	}
	return prefixes
}

// appConfig is the process-wide configuration loaded at startup
var appConfig Config

// loadConfig reads configuration from a JSON file. The path can be overridden
// using the API_GATE_CONFIG_PATH environment variable. If the file cannot be
// read or parsed, sensible defaults are applied.
func loadConfig() {
	path := os.Getenv("API_GATE_CONFIG_PATH")
	if path == "" {
		path = "./config.json"
	}

	data, err := os.ReadFile(path)
	if err != nil {
		appConfig = defaultConfig()
		log.WithError(err).Warn("Could not read config file, using default config")
		return
	}

	var cfg Config
	if err := json.Unmarshal(data, &cfg); err != nil {
		appConfig = defaultConfig()
		log.WithError(err).Warn("Invalid config file, using default config")
		return
	}

	appConfig = cfg
}

// defaultConfig returns the built-in defaults used when no config file is provided
func defaultConfig() Config {
	return Config{
		APIRootPrefixes: []string{"/api/beta", "/api/v1"},
		PublicPaths:     defaultPublicPaths,
		PublicRateLimit: defaultPublicRateLimit,
		FreeTierBlockedPaths: []string{
			"/accounting/events",
			"/accounting/balance-history",
			"/portfolio/events",
			"/portfolio/transactions",
			"/portfolio/allocation",
			"/analytics/macro/aggregated",
			"/analytics/subnets/transactions",
			"/analytics/subnets/aggregated",
			"/apy/alpha",
			"/portfolio/stake-transfers/external",
			"/portfolio/stake-transfers/internal",
			"/graph/network",
			"/block/{block_range}/events",
			"/subnets/ohlc",
		},
	}
}

// matchesPattern checks if a request path matches a pattern with placeholders like {block_range}.
// Example: pattern "/block/{block_range}/events" matches "/block/6700000/events" and "/block/6700000-6700100/events"
// but not "/block/6700000/123/events" or "/block/events/query".
func matchesPattern(pattern, path string) bool {
	// Check if pattern contains placeholders
	if !strings.Contains(pattern, "{") || !strings.Contains(pattern, "}") {
		return false
	}

	// Convert pattern to regex: replace {name} with [^/]+ (one or more non-slash characters)
	// Escape special regex characters first
	regexPattern := regexp.QuoteMeta(pattern)
	// Replace \{name\} with [^/]+
	placeholderRegex := regexp.MustCompile(`\\\{[^}]+\\\}`)
	regexPattern = placeholderRegex.ReplaceAllString(regexPattern, `[^/]+`)
	// Anchor to start and end to ensure exact match
	regexPattern = "^" + regexPattern + "$"

	matched, err := regexp.MatchString(regexPattern, path)
	return err == nil && matched
}

// isBlockedForFree returns true if the provided path is disallowed for free-tier keys.
// Matching is done via exact path or prefix match (e.g., "/a/b" blocks "/a/b/c").
// Patterns with placeholders like {block_range} are also supported for exact segment matching.
func isBlockedForFree(requestPath string) bool {
	pathToCheck := requestPath
	for _, rootPrefix := range appConfig.rootPrefixes() {
		if rootPrefix == "" || rootPrefix == "/" {
			continue
		}
		if strings.HasPrefix(requestPath, rootPrefix) {
			pathToCheck = strings.TrimPrefix(requestPath, rootPrefix)
			if !strings.HasPrefix(pathToCheck, "/") {
				pathToCheck = "/" + pathToCheck
			}
			break
		}
	}

	for _, prefix := range appConfig.FreeTierBlockedPaths {
		// Normalize prefix to start with '/'
		if prefix != "" && !strings.HasPrefix(prefix, "/") {
			prefix = "/" + prefix
		}

		// Check for pattern matching (paths with {placeholder})
		if strings.Contains(prefix, "{") && strings.Contains(prefix, "}") {
			if matchesPattern(prefix, requestPath) || matchesPattern(prefix, pathToCheck) {
				return true
			}
			continue
		}

		// Match against both raw and normalized path (exact or prefix match)
		if requestPath == prefix || strings.HasPrefix(requestPath, prefix+"/") {
			return true
		}
		if pathToCheck == prefix || strings.HasPrefix(pathToCheck, prefix+"/") {
			return true
		}
	}
	return false
}

// isPublicPath reports whether a request path may be served without an API
// key. Only exact matches count (a trailing slash is tolerated): unlike the
// free-tier blocklist there is no prefix matching and no root-prefix
// stripping, because opening a path in one namespace must not open its
// paid counterpart in another.
func isPublicPath(requestPath string) bool {
	normalized := strings.TrimSuffix(requestPath, "/")
	for _, public := range appConfig.publicPaths() {
		if public == "" {
			continue
		}
		if !strings.HasPrefix(public, "/") {
			public = "/" + public
		}
		if normalized == strings.TrimSuffix(public, "/") {
			return true
		}
	}
	return false
}
