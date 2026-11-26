package main

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gorilla/mux"
)

func TestSafeReturnTo(t *testing.T) {
	t.Parallel()
	cases := []struct {
		in, fallback, want string
	}{
		{"", "/keys", "/keys"},
		{"/keys?q=a", "/keys", "/keys?q=a"},
		{"/wallets/5Fabc", "/keys", "/wallets/5Fabc"},
		{"//evil", "/keys", "/keys"},
		{"//evil.test", "/keys", "/keys"},
		{"https://evil.test", "/keys", "/keys"},
		{"http://evil.test/keys", "/keys", "/keys"},
		{"/keys\n", "/keys", "/keys"},
		{"keys", "/keys", "/keys"},
		{"/\\evil", "/keys", "/keys"},
		{"/\\\\evil", "/keys", "/keys"},
		{"///evil", "/keys", "/keys"},
		{"/batch-update", "/keys", "/keys"},
	}
	for _, tc := range cases {
		if got := safeReturnTo(tc.in, tc.fallback); got != tc.want {
			t.Errorf("safeReturnTo(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestDeleteRedirectKeepsReturnToQuery(t *testing.T) {
	t.Parallel()
	req := httptest.NewRequest(http.MethodPost, "/keys/key_1?return_to=%2Fkeys%3Fq%3Da%26page%3D2", nil)
	got := returnToFrom(req, "/keys")
	if got != "/keys?q=a&page=2" {
		t.Fatalf("return_to = %q", got)
	}
	dest := appendQuery(got, "deleted", "1")
	if dest != "/keys?deleted=1&page=2&q=a" {
		t.Fatalf("dest = %s", dest)
	}
}

func TestParseKeysFilter(t *testing.T) {
	t.Parallel()
	req := httptest.NewRequest(http.MethodGet, "/keys?q=acme&tier=premium&status=expired&sort=usage&page=2", nil)
	f := parseKeysFilter(req)
	if f.Q != "acme" || f.Tier != "premium" || f.Status != "expired" || f.Sort != "usage" || f.Page != 2 {
		t.Fatalf("unexpected filter: %+v", f)
	}
	// url.Values.Encode sorts by key
	if qs := f.PageURL(2); qs != "?page=2&q=acme&sort=usage&status=expired&tier=premium" {
		t.Fatalf("query = %s", qs)
	}
	if qs := f.URL("free", "", "acme", "created"); qs != "?q=acme&tier=free" {
		t.Fatalf("facet url = %s", qs)
	}
}

func TestFlashFromQuery(t *testing.T) {
	t.Parallel()
	req := httptest.NewRequest(http.MethodGet, "/keys?batch_updated=4", nil)
	msg, kind := flashFromQuery(req)
	if msg != "Updated 4 keys." || kind != "success" {
		t.Fatalf("got %q %q", msg, kind)
	}
}

func TestAppendQuery(t *testing.T) {
	t.Parallel()
	got := appendQuery("/keys?q=a", "deleted", "1")
	if got != "/keys?deleted=1&q=a" {
		t.Fatalf("got %s", got)
	}
}

func TestTruncateMiddle(t *testing.T) {
	t.Parallel()
	if got := truncateMiddle("abc", 12); got != "abc" {
		t.Fatalf("short: %q", got)
	}
	got := truncateMiddle("abcdefghijklmnop", 12)
	if got != "abcde…klmnop" {
		t.Fatalf("middle: %q", got)
	}
}

// renderError used to call WriteHeader before rendering, which made the
// Content-Type header a no-op and logged a superfluous WriteHeader warning.
func TestRenderErrorSetsStatusAndContentType(t *testing.T) {
	rr := httptest.NewRecorder()
	renderError(rr, http.StatusNotFound, "Key not found", "no such key")

	if rr.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want %d", rr.Code, http.StatusNotFound)
	}
	if ct := rr.Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/html") {
		t.Fatalf("content type = %q, want text/html", ct)
	}
	if body := rr.Body.String(); !strings.Contains(body, "no such key") {
		t.Fatalf("body missing message: %s", body)
	}
}

// A canceled request means the client is gone, so nothing should be rendered.
func TestRenderLoadErrorIgnoresCanceledRequests(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	req := httptest.NewRequest(http.MethodGet, "/keys", nil).WithContext(ctx)

	rr := httptest.NewRecorder()
	renderLoadError(rr, req, "Could not load keys", context.Canceled)
	if rr.Body.Len() != 0 {
		t.Fatalf("expected no body, got %q", rr.Body.String())
	}

	rr = httptest.NewRecorder()
	renderLoadError(rr, httptest.NewRequest(http.MethodGet, "/keys", nil), "Could not load keys", errors.New("boom"))
	if rr.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500", rr.Code)
	}
}

func TestParseCounter(t *testing.T) {
	t.Parallel()
	if n, ok := parseCounter("42"); !ok || n != 42 {
		t.Fatalf("got %d %v", n, ok)
	}
	if _, ok := parseCounter(nil); ok {
		t.Fatal("nil should report missing")
	}
	if _, ok := parseCounter("nope"); ok {
		t.Fatal("non-numeric should report missing")
	}
}

func TestStatsUIRedirects(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/keys/key_abc/stats?return_to=%2Fkeys%3Fq%3Da", nil)
	req = mux.SetURLVars(req, map[string]string{"key": "key_abc"})
	rr := httptest.NewRecorder()
	statsUI(rr, req)
	if rr.Code != http.StatusFound {
		t.Fatalf("status = %d", rr.Code)
	}
	loc := rr.Header().Get("Location")
	if !strings.Contains(loc, "/keys/key_abc/edit") || !strings.Contains(loc, "#usage") {
		t.Fatalf("location = %s", loc)
	}
}

func TestKeysForBatchUpdate(t *testing.T) {
	t.Parallel()
	keys := []APIKey{
		{KeyID: "key_a", Tier: "free"},
		{KeyID: "key_b", Tier: "premium"},
		{KeyID: "key_c", Tier: "free"},
	}
	got := keysForBatchUpdate(keys, "free")
	if len(got) != 2 || got[0].KeyID != "key_a" || got[1].KeyID != "key_c" {
		t.Fatalf("tier: %+v", got)
	}
	if got := keysForBatchUpdate(keys, "standard"); len(got) != 0 {
		t.Fatalf("empty tier: %+v", got)
	}
}
