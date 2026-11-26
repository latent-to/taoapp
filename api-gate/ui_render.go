package main

import (
	"bytes"
	"context"
	"errors"
	"html/template"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	log "github.com/sirupsen/logrus"
)

type uiCrumb struct {
	Label string
	URL   string
}

type uiPage struct {
	Title       string
	Nav         string
	Flash       string
	FlashType   string
	ReturnTo    string
	Breadcrumbs []uiCrumb
	Data        any
}

type keysFilter struct {
	Q      string
	Tier   string
	Status string
	Sort   string
	Page   int
}

func (f keysFilter) query(page int) string {
	v := url.Values{}
	if f.Q != "" {
		v.Set("q", f.Q)
	}
	if f.Tier != "" {
		v.Set("tier", f.Tier)
	}
	if f.Status != "" {
		v.Set("status", f.Status)
	}
	if f.Sort != "" && f.Sort != "created" {
		v.Set("sort", f.Sort)
	}
	if page > 1 {
		v.Set("page", strconv.Itoa(page))
	}
	enc := v.Encode()
	if enc == "" {
		return ""
	}
	return "?" + enc
}

func (f keysFilter) URL(tier, status, q, sort string) string {
	return keysFilter{Q: q, Tier: tier, Status: status, Sort: sort}.query(1)
}

func (f keysFilter) PageURL(page int) string {
	return f.query(page)
}

func parseKeysFilter(r *http.Request) keysFilter {
	q := r.URL.Query()
	page := parseInt(q.Get("page"), 1)
	if page < 1 {
		page = 1
	}
	sortBy := q.Get("sort")
	switch sortBy {
	case "usage", "expiry", "name":
	default:
		sortBy = "created"
	}
	status := q.Get("status")
	switch status {
	case "active", "inactive", "expired":
	default:
		status = ""
	}
	tier := q.Get("tier")
	switch tier {
	case "free", "standard", "premium":
	default:
		tier = ""
	}
	return keysFilter{
		Q:      strings.TrimSpace(q.Get("q")),
		Tier:   tier,
		Status: status,
		Sort:   sortBy,
		Page:   page,
	}
}

func allowedReturnPath(path string) bool {
	switch path {
	case "/keys", "/wallets":
		return true
	}
	return strings.HasPrefix(path, "/keys/") || strings.HasPrefix(path, "/wallets/")
}

func safeReturnTo(raw, fallback string) string {
	if fallback == "" {
		fallback = "/keys"
	}
	s := strings.TrimSpace(raw)
	if s == "" {
		return fallback
	}
	// Normalize backslashes before parsing; some clients treat '\' as '/'.
	s = strings.ReplaceAll(s, "\\", "/")
	u, err := url.Parse(s)
	if err != nil || u.IsAbs() || u.Host != "" || u.Scheme != "" || u.Opaque != "" {
		return fallback
	}
	path := u.Path
	if path == "" || path[0] != '/' {
		return fallback
	}
	if len(path) >= 2 && (path[1] == '/' || path[1] == '\\') {
		return fallback
	}
	if !allowedReturnPath(path) {
		return fallback
	}
	out := path
	if u.RawQuery != "" {
		out += "?" + u.RawQuery
	}
	if u.Fragment != "" {
		out += "#" + u.Fragment
	}
	return out
}

func returnToFrom(r *http.Request, fallback string) string {
	raw := r.URL.Query().Get("return_to")
	if raw == "" && r.Method == http.MethodPost {
		_ = r.ParseForm()
		raw = r.FormValue("return_to")
	}
	return safeReturnTo(raw, fallback)
}

func listPathFromRequest(r *http.Request) string {
	if r.URL.RawQuery == "" {
		return "/keys"
	}
	return "/keys?" + r.URL.RawQuery
}

func flashFromQuery(r *http.Request) (string, string) {
	q := r.URL.Query()
	if q.Get("saved") != "" {
		return "Key saved.", "success"
	}
	if q.Get("cors") != "" {
		return "CORS origins updated.", "success"
	}
	if q.Get("deleted") != "" {
		return "Key deleted.", "success"
	}
	if n := q.Get("batch_updated"); n != "" {
		return "Updated " + n + " keys.", "success"
	}
	return "", ""
}

func queryEscape(s string) string {
	return url.QueryEscape(s)
}

var (
	uiFuncMap = template.FuncMap{
		"percentage": func(part, total int64) int {
			if total == 0 {
				return 0
			}
			return int(float64(part) / float64(total) * 100)
		},
		"add":          func(a, b int) int { return a + b },
		"queryEscape":  queryEscape,
		"displayKeyID": displayKeyID,
		"rfc3339": func(t time.Time) string {
			if t.IsZero() {
				return ""
			}
			return t.UTC().Format(time.RFC3339)
		},
		"health": func(status string, expiry time.Time) string {
			return keyHealth(status, expiry, time.Now().UTC())
		},
	}
	uiTemplates   = map[string]*template.Template{}
	uiTemplatesMu sync.Mutex
)

func parseUITemplate(page string) (*template.Template, error) {
	uiTemplatesMu.Lock()
	defer uiTemplatesMu.Unlock()
	if t, ok := uiTemplates[page]; ok {
		return t, nil
	}
	t, err := template.New("layout").Funcs(uiFuncMap).ParseFiles("templates/layout.html", "templates/"+page)
	if err != nil {
		return nil, err
	}
	uiTemplates[page] = t
	return t, nil
}

// renderPage renders into a buffer first so that a template failure can still
// produce a clean 500 instead of appending an error to a half-written page.
func renderPage(w http.ResponseWriter, status int, page string, p uiPage) {
	if p.FlashType == "" {
		p.FlashType = "success"
	}
	t, err := parseUITemplate(page)
	if err != nil {
		http.Error(w, "Template error: "+err.Error(), http.StatusInternalServerError)
		return
	}
	var buf bytes.Buffer
	if err := t.ExecuteTemplate(&buf, "layout", p); err != nil {
		http.Error(w, "Template rendering error: "+err.Error(), http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(status)
	_, _ = buf.WriteTo(w)
}

func renderError(w http.ResponseWriter, status int, title, message string) {
	renderPage(w, status, "error.html", uiPage{
		Title:     title,
		Nav:       "keys",
		Flash:     message,
		FlashType: "danger",
		Data:      nil,
	})
}

// renderLoadError reports a failure to fetch page data. A canceled context means
// the client hung up mid-request, so there is nobody left to render an error for.
func renderLoadError(w http.ResponseWriter, r *http.Request, title string, err error) {
	if errors.Is(err, context.Canceled) || errors.Is(r.Context().Err(), context.Canceled) {
		return
	}
	log.WithError(err).Error(title)
	renderError(w, http.StatusInternalServerError, title, err.Error())
}

func appendQuery(path, key, value string) string {
	u, err := url.Parse(path)
	if err != nil || path == "" || u.IsAbs() || u.Host != "" {
		u, _ = url.Parse("/keys")
	}
	q := u.Query()
	q.Set(key, value)
	u.RawQuery = q.Encode()
	return u.RequestURI()
}

func truncateMiddle(s string, keep int) string {
	if keep < 4 || len(s) <= keep {
		return s
	}
	left := (keep - 1) / 2
	right := keep - 1 - left
	return s[:left] + "…" + s[len(s)-right:]
}

func parseInt(s string, defaultVal int) int {
	val, err := strconv.Atoi(s)
	if err != nil {
		return defaultVal
	}
	return val
}

func parseInt64(s string, defaultVal int64) int64 {
	val, err := strconv.ParseInt(s, 10, 64)
	if err != nil {
		return defaultVal
	}
	return val
}
