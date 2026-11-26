package main

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"fmt"
	"os"
	"sync"
	"time"

	log "github.com/sirupsen/logrus"
	"golang.org/x/crypto/argon2"
)

// Argon2id parameters
const (
	argonTime    = 1         // iterations
	argonMemory  = 64 * 1024 // 64MB
	argonThreads = 4         // parallelism
	argonKeyLen  = 32        // output size
)

// Cache for validated keys - maps API key to key ID
var (
	keyCache     = make(map[string]keyCacheEntry)   // map[apiKey]keyCacheEntry
	keyCacheMu   sync.RWMutex                       // mutex for thread safety
	cacheTimeout = 30 * time.Minute                 // cache timeout
	cacheCleanup = time.NewTicker(10 * time.Minute) // cleanup ticker
	serverSecret []byte                             // Loaded from environment variable
)

// Key cache entry with expiration
type keyCacheEntry struct {
	keyID     string
	expiresAt time.Time
}

// Initialize the key authentication system
func initKeyAuthSystem() {
	// Load server secret from environment variable
	secretEnv := os.Getenv("API_SERVER_SECRET")
	if secretEnv == "" {
		log.Fatal("API_SERVER_SECRET environment variable must be set")
	}
	serverSecret = []byte(secretEnv)

	// Start background cache cleanup
	go func() {
		for range cacheCleanup.C {
			cleanupExpiredCache()
		}
	}()

	log.Info("Key authentication system initialized")
}

// Generate a new API key with hash and salt
func generateAPIKey() (string, []byte, error) {
	// Generate a secure random key (32 bytes = 256 bits)
	keyBytes := make([]byte, 32)
	if _, err := rand.Read(keyBytes); err != nil {
		return "", nil, fmt.Errorf("failed to generate random key: %w", err)
	}

	// Generate a secure random salt (16 bytes = 128 bits)
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return "", nil, fmt.Errorf("failed to generate salt: %w", err)
	}

	// Convert key to hex string (64 chars)
	keyString := hex.EncodeToString(keyBytes)

	return keyString, salt, nil
}

// Hash an API key using Argon2id
func hashAPIKey(key string, salt []byte) (string, error) {
	if len(salt) == 0 {
		return "", fmt.Errorf("salt cannot be empty")
	}

	// Combine the key with server secret for additional security
	keyBytes := []byte(key)
	keyWithSecret := append(keyBytes, serverSecret...)

	// Generate the hash using Argon2id
	hash := argon2.IDKey(
		keyWithSecret,
		salt,
		argonTime,
		argonMemory,
		argonThreads,
		argonKeyLen,
	)

	return hex.EncodeToString(hash), nil
}

// Verify an API key against its stored hash
func verifyAPIKey(key string, storedHash string, salt []byte) (bool, error) {
	// Hash the provided key with the same salt
	computedHash, err := hashAPIKey(key, salt)
	if err != nil {
		return false, err
	}

	// Constant-time comparison to prevent timing attacks
	return subtle.ConstantTimeCompare([]byte(computedHash), []byte(storedHash)) == 1, nil
}

// Cleanup expired cache entries
func cleanupExpiredCache() {
	keyCacheMu.Lock()
	defer keyCacheMu.Unlock()

	now := time.Now()
	for k, entry := range keyCache {
		if entry.expiresAt.Before(now) {
			delete(keyCache, k)
		}
	}
}

// Add an entry to the key cache
func cacheKey(apiKey, keyID string) {
	keyCacheMu.Lock()
	defer keyCacheMu.Unlock()

	keyCache[apiKey] = keyCacheEntry{
		keyID:     keyID,
		expiresAt: time.Now().Add(cacheTimeout),
	}
}

// Remove an entry from the key cache
func invalidateKeyCache(apiKey string) {
	keyCacheMu.Lock()
	defer keyCacheMu.Unlock()

	delete(keyCache, apiKey)
}

// Check if a key is in the cache
func checkKeyCache(apiKey string) (string, bool) {
	keyCacheMu.RLock()
	defer keyCacheMu.RUnlock()

	entry, found := keyCache[apiKey]
	if found && time.Now().Before(entry.expiresAt) {
		return entry.keyID, true
	}
	return "", false
}
