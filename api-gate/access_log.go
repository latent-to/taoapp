package main

import (
	"crypto/rand"
	"fmt"
	"net"
	"net/http"
	"os"
	"strings"
	"unicode"

	log "github.com/sirupsen/logrus"
)

const (
	clientIPSourceCloudflare = "cloudflare"
	clientIPSourcePeer       = "peer"
	maxRequestIDLen          = 128
)

// clientIPSource is peer (TCP only) or cloudflare (CF-Connecting-IP, then
// X-Real-IP, then peer). Default is cloudflare. Tests and local dev set
// CLIENT_IP_SOURCE=peer.
var clientIPSource = clientIPSourceCloudflare

func applyClientIPSource(raw string) error {
	v := strings.ToLower(strings.TrimSpace(raw))
	switch v {
	case "", clientIPSourceCloudflare:
		clientIPSource = clientIPSourceCloudflare
		return nil
	case clientIPSourcePeer:
		clientIPSource = clientIPSourcePeer
		return nil
	default:
		return fmt.Errorf("invalid CLIENT_IP_SOURCE %q (want peer or cloudflare)", raw)
	}
}

func loadClientIPSource() {
	if err := applyClientIPSource(os.Getenv("CLIENT_IP_SOURCE")); err != nil {
		log.Fatal(err)
	}
}

type accessRecord struct {
	RequestID string
	Auth      string
	KeyID     string
	Tier      string
	Status    int
	Outcome   string
}

type adminRecord struct {
	Action    string
	KeyID     string
	Tier      string
	Wallet    string
	FromKeyID string
}

func resolveRequestID(r *http.Request) string {
	return resolveRequestIDValue(r.Header.Get("X-Request-ID"))
}

func resolveRequestIDValue(raw string) string {
	if id, ok := validRequestID(raw); ok {
		return id
	}
	return generateRequestID()
}

func validRequestID(raw string) (string, bool) {
	s := strings.TrimSpace(raw)
	if s == "" || len(s) > maxRequestIDLen {
		return "", false
	}
	for _, r := range s {
		if r > unicode.MaxASCII || unicode.IsControl(r) || unicode.IsSpace(r) {
			return "", false
		}
	}
	return s, true
}

func generateRequestID() string {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return "gate-00000000-0000-0000-0000-000000000000"
	}
	return fmt.Sprintf("gate-%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:])
}

func emitAccess(r *http.Request, rec *accessRecord) {
	if rec == nil {
		return
	}
	fields := log.Fields{
		"event":      "access",
		"request_id": rec.RequestID,
		"method":     r.Method,
		"path":       r.URL.Path,
		"status":     rec.Status,
		"auth":       rec.Auth,
		"client_ip":  clientIP(r),
		"outcome":    rec.Outcome,
	}
	if rec.KeyID != "" {
		fields["key_id"] = rec.KeyID
	}
	if rec.Tier != "" {
		fields["tier"] = rec.Tier
	}
	log.WithFields(fields).Info("access")
}

func emitAdmin(r *http.Request, rec adminRecord) {
	fields := log.Fields{
		"event":     "admin",
		"action":    rec.Action,
		"key_id":    rec.KeyID,
		"client_ip": clientIP(r),
	}
	if rec.Tier != "" {
		fields["tier"] = rec.Tier
	}
	if rec.Wallet != "" {
		fields["wallet"] = rec.Wallet
	}
	if rec.FromKeyID != "" {
		fields["from_key_id"] = rec.FromKeyID
	}
	log.WithFields(fields).Info("admin")
}

func headerLooksLikeIP(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if host, _, err := net.SplitHostPort(s); err == nil {
		s = host
	}
	if net.ParseIP(s) == nil {
		return ""
	}
	return s
}

// clientIP is the address used for access logs, admin logs, public rate
// limits, and X-Real-IP to the API.
func clientIP(r *http.Request) string {
	peer := remoteHost(r)
	if clientIPSource != clientIPSourceCloudflare {
		return peer
	}
	if ip := headerLooksLikeIP(r.Header.Get("CF-Connecting-IP")); ip != "" {
		return ip
	}
	if ip := headerLooksLikeIP(r.Header.Get("X-Real-IP")); ip != "" {
		return ip
	}
	return peer
}
