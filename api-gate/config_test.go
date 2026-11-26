package main

import "testing"

// Legacy config files carry only api_root_prefix: "/api/beta". The built-in
// prefixes must still be stripped so free-tier blocking covers /api/v1 paths.
func TestIsBlockedForFreeLegacySinglePrefixConfig(t *testing.T) {
	orig := appConfig
	defer func() { appConfig = orig }()

	appConfig = Config{
		APIRootPrefix:        "/api/beta",
		FreeTierBlockedPaths: []string{"/portfolio/allocation"},
	}

	for _, path := range []string{
		"/api/beta/portfolio/allocation",
		"/api/v1/portfolio/allocation",
		"/portfolio/allocation",
	} {
		if !isBlockedForFree(path) {
			t.Errorf("expected %s to be blocked for free tier", path)
		}
	}

	for _, path := range []string{
		"/api/v1/portfolio/allocations",
		"/api/beta/apy/root",
	} {
		if isBlockedForFree(path) {
			t.Errorf("expected %s to be allowed for free tier", path)
		}
	}
}

func TestRootPrefixesDeduplicates(t *testing.T) {
	c := Config{
		APIRootPrefix:   "/api/beta",
		APIRootPrefixes: []string{"/api/beta", "/api/v1", "/api/v2"},
	}
	prefixes := c.rootPrefixes()
	seen := map[string]bool{}
	for _, p := range prefixes {
		if seen[p] {
			t.Errorf("duplicate prefix %s in %v", p, prefixes)
		}
		seen[p] = true
	}
	for _, want := range []string{"/api/beta", "/api/v1", "/api/v2"} {
		if !seen[want] {
			t.Errorf("missing prefix %s in %v", want, prefixes)
		}
	}
}

func TestIsPublicPathDefaultsExactMatchOnly(t *testing.T) {
	orig := appConfig
	defer func() { appConfig = orig }()
	appConfig = Config{} // config file predates public_paths: defaults apply

	for _, path := range []string{
		"/api/v1/portfolio/history",
		"/api/v1/portfolio/history/",
		"/api/v1/subnets/ohlc",
	} {
		if !isPublicPath(path) {
			t.Errorf("expected %s to be public", path)
		}
	}
	for _, path := range []string{
		"/api/beta/subnets/ohlc",               // paid beta route must stay keyed
		"/api/beta/portfolio/historical-stake", // paid beta route must stay keyed
		"/subnets/ohlc",                        // no root-prefix stripping
		"/api/v1/subnets/ohlc/extra",           // no prefix matching
		"/api/v1/portfolio/histories",
		"/api/v1/portfolio/allocation",
		"",
	} {
		if isPublicPath(path) {
			t.Errorf("expected %s to require an API key", path)
		}
	}
}

func TestIsPublicPathExplicitEmptyListDisablesAnonymousAccess(t *testing.T) {
	orig := appConfig
	defer func() { appConfig = orig }()
	appConfig = Config{PublicPaths: []string{}}

	if isPublicPath("/api/v1/subnets/ohlc") {
		t.Error("an explicit empty public_paths must disable anonymous access")
	}
}

func TestIsPublicPathConfiguredListNormalisesLeadingSlash(t *testing.T) {
	orig := appConfig
	defer func() { appConfig = orig }()
	appConfig = Config{PublicPaths: []string{"api/v1/custom", ""}}

	if !isPublicPath("/api/v1/custom") {
		t.Error("expected configured path without leading slash to match")
	}
	if isPublicPath("/api/v1/subnets/ohlc") {
		t.Error("configured list replaces the defaults")
	}
	if isPublicPath("/") {
		t.Error("an empty entry must not match the root")
	}
}

func TestPublicRateLimitFallsBackToDefault(t *testing.T) {
	if got := (Config{}).publicRateLimit(); got != defaultPublicRateLimit {
		t.Errorf("unset limit: got %d, want %d", got, defaultPublicRateLimit)
	}
	if got := (Config{PublicRateLimit: -5}).publicRateLimit(); got != defaultPublicRateLimit {
		t.Errorf("negative limit: got %d, want %d", got, defaultPublicRateLimit)
	}
	if got := (Config{PublicRateLimit: 10}).publicRateLimit(); got != 10 {
		t.Errorf("configured limit: got %d, want 10", got)
	}
}

// The free-tier blocklist matches "/subnets/ohlc" in every namespace; the
// proxy exempts public paths so a free key is not denied what anonymous
// callers get (checked here at the predicate level the proxy combines).
func TestPublicPathIsBlockedForFreeButExempted(t *testing.T) {
	orig := appConfig
	defer func() { appConfig = orig }()
	appConfig = defaultConfig()

	public := "/api/v1/subnets/ohlc"
	if !isBlockedForFree(public) {
		t.Fatalf("precondition: %s should match the free-tier blocklist", public)
	}
	if !isPublicPath(public) {
		t.Fatalf("%s should be public", public)
	}
	if blocked := isBlockedForFree(public) && !isPublicPath(public); blocked {
		t.Errorf("free-tier keys must reach public path %s", public)
	}
	paid := "/api/beta/subnets/ohlc"
	if blocked := isBlockedForFree(paid) && !isPublicPath(paid); !blocked {
		t.Errorf("free-tier keys must still be blocked from %s", paid)
	}
}
