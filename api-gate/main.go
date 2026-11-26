package main

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"time"

	"github.com/gorilla/mux"
	"github.com/redis/go-redis/v9"
	log "github.com/sirupsen/logrus"
)

const (
	ProxyPort = "8081"
	AdminPort = "8082"
)

var (
	targetAPI = os.Getenv("TARGET_API")
	redisURL  = os.Getenv("REDIS_URL")
	client    *redis.Client
)

// PendingPlanChange represents a scheduled plan change
type PendingPlanChange struct {
	ID              string    `json:"id,omitempty"`
	NewRateLimit    int       `json:"new_rate_limit"`
	NewMonthlyQuota int64     `json:"new_monthly_quota"`
	EffectiveDate   time.Time `json:"effective_date"`
	ScheduledAt     time.Time `json:"scheduled_at"`
	TxHash          string    `json:"tx_hash"`
	ChangeType      string    `json:"change_type"` // "upgrade" or "downgrade"
}

// APIKey Use the APIKeySecure struct from keyauth.go
type APIKey struct {
	Key                string              `json:"key,omitempty"`                  // Only used during initial creation, omitted in responses
	KeyID              string              `json:"key_id"`                         // Unique identifier for the key (in Redis)
	KeyHash            string              `json:"key_hash"`                       // Argon2id hash of the key
	KeySalt            string              `json:"key_salt"`                       // Unique salt per key
	KeyCreatedAt       time.Time           `json:"key_created_at"`                 // Creation timestamp
	Status             string              `json:"status"`                         // active/inactive
	RateLimit          int                 `json:"rate_limit"`                     // Requests per minute
	MonthlyQuota       int64               `json:"monthly_quota"`                  // Maximum requests per month
	Name               string              `json:"name"`                           // User-provided name
	Email              string              `json:"email"`                          // User-provided email
	Tier               string              `json:"tier"`                           // Plan tier (free, standard, premium)
	ExpiryDate         time.Time           `json:"expiry_date,omitempty"`          // When the key expires
	AllowedOrigins     []string            `json:"allowed_origins"`                // CORS allowed origins for this API key
	PendingPlanChanges []PendingPlanChange `json:"pending_plan_changes,omitempty"` // All scheduled changes
	NextBillingCycle   time.Time           `json:"next_billing_cycle"`             // When next billing cycle starts
}

type KeyInput struct {
	Name           string   `json:"name"`
	Email          string   `json:"email"`
	MonthlyQuota   int64    `json:"monthly_quota"`
	RateLimit      int      `json:"rate_limit"`
	TxHash         string   `json:"tx_hash"`
	WalletAddress  string   `json:"walletAddress,omitempty"`
	Tier           string   `json:"tier"`
	Months         int      `json:"months"`
	AllowedOrigins []string `json:"allowed_origins,omitempty"` // CORS allowed origins
}

func main() {
	// Initialize key auth system with background cache cleanup
	initKeyAuthSystem()

	// Load application configuration
	loadConfig()
	loadClientIPSource()

	// Set up structured logging
	log.SetFormatter(&log.JSONFormatter{})
	log.SetOutput(os.Stdout)

	if targetAPI == "" || redisURL == "" {
		log.Fatal("Missing required environment variable: TARGET_API, REDIS_URL")
	}

	// Initialize Redis client
	client = redis.NewClient(&redis.Options{
		Addr:            redisURL,
		Password:        os.Getenv("PASSWORD"),
		DialTimeout:     5 * time.Second,
		ReadTimeout:     3 * time.Second,
		WriteTimeout:    3 * time.Second,
		PoolSize:        10,
		MinIdleConns:    2,
		MaxRetries:      3,
		MinRetryBackoff: 100 * time.Millisecond,
		MaxRetryBackoff: 300 * time.Millisecond,
		ConnMaxLifetime: time.Minute,
	})

	defer client.Close()
	if err := client.Ping(context.Background()).Err(); err != nil {
		log.WithError(err).Fatal("Failed to connect to KeyDB")
	}

	ctx := context.Background()
	if err := loadScripts(ctx, client); err != nil {
		log.Fatalf("Failed to load scripts: %v", err)
	}

	startX402(ctx)

	// Start background plan change processor
	go startPlanChangeProcessor()

	// ===== API Gateway (port 8081) =====
	// This is the main API proxy that forwards requests to the target API
	// after validating API keys and applying rate limiting
	mainRouter := mux.NewRouter()

	// Health check endpoint for kubernetes probes
	mainRouter.HandleFunc("/health", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		w.Write([]byte("OK"))
	}).Methods("GET")

	// Proxy handler for all other paths
	mainRouter.PathPrefix("/").HandlerFunc(proxyHandler).Methods("GET", "POST", "PUT", "DELETE", "OPTIONS")

	// ===== Admin Server (port 8082) =====
	// This server provides both REST API endpoints for automation
	// and HTML UI pages for administration
	adminRouter := mux.NewRouter()

	// ===== API Endpoints =====
	// All REST API endpoints for programmatic access
	apiRouter := adminRouter.PathPrefix("/api").Subrouter()
	apiRouter.HandleFunc("/keys", listKeysHandler).Methods("GET")
	apiRouter.HandleFunc("/keys", addKeyHandler).Methods("POST")
	apiRouter.HandleFunc("/keys/{key}", updateKeyHandler).Methods("PUT")
	apiRouter.HandleFunc("/keys/{key}", deleteKeyHandler).Methods("DELETE")
	apiRouter.HandleFunc("/keys/{key}/renew", renewKeyHandler).Methods("POST")
	apiRouter.HandleFunc("/keys/{key}/regenerate", regenerateKeyHandler).Methods("POST")
	apiRouter.HandleFunc("/keys/{key}/cors", updateCORSOriginsHandler).Methods("PUT")
	apiRouter.HandleFunc("/keys/{key}/plan-status", getPlanStatusHandler).Methods("GET")
	apiRouter.HandleFunc("/stats/{key}", statsHandler).Methods("GET")
	apiRouter.HandleFunc("/wallet/{wallet_address}/keys", getKeysByWalletHandler).Methods("GET")

	// ===== Admin UI Endpoints =====
	// HTML UI pages for human administration
	adminRouter.HandleFunc("/", serveAdminUI)
	adminRouter.HandleFunc("/keys", listKeysUI).Methods("GET")
	adminRouter.HandleFunc("/wallets", listWalletsUI).Methods("GET")
	adminRouter.HandleFunc("/wallets/{wallet_address}", walletDetailUI).Methods("GET")
	adminRouter.HandleFunc("/keys/new", createKeyUI).Methods("GET", "POST")
	adminRouter.HandleFunc("/keys/{key}/edit", editKeyUI).Methods("GET", "POST")
	adminRouter.HandleFunc("/keys/{key}/edit/cors", updateKeyCORSUI).Methods("POST")
	adminRouter.HandleFunc("/keys/{key}/delete", confirmDeleteKeyUI).Methods("GET")
	adminRouter.HandleFunc("/keys/{key}/regenerate", regenerateKeyUI).Methods("GET", "POST")
	adminRouter.HandleFunc("/keys/{key}/stats", statsUI).Methods("GET")
	adminRouter.HandleFunc("/keys/{key}", deleteKeyHandler).Methods("POST")
	adminRouter.HandleFunc("/batch-update", batchUpdateKeysUI).Methods("GET", "POST")

	// Static files (CSS, JS, etc.)
	adminRouter.PathPrefix("/static/").Handler(http.StripPrefix("/static/", http.FileServer(http.Dir("./static"))))

	// Start servers on separate ports
	go func() {
		log.WithFields(log.Fields{"port": ProxyPort, "target": targetAPI}).Info("Starting API Gateway server")
		if err := http.ListenAndServe(":"+ProxyPort, mainRouter); err != nil {
			log.WithError(err).Fatal("API Gateway server failed")
		}
	}()

	log.WithFields(log.Fields{"port": AdminPort}).Info("Starting admin server")
	if err := http.ListenAndServe(":"+AdminPort, adminRouter); err != nil {
		log.WithError(err).Fatal("Admin server failed")
	}
}

func loadScripts(ctx context.Context, client *redis.Client) error {
	scripts := []string{
		minuteRateLimitLuaScript,
		checkMonthlyQuotaLuaScript,
	}

	for _, script := range scripts {
		sha, err := client.ScriptLoad(ctx, script).Result()
		if err != nil {
			return fmt.Errorf("failed to load script: %w", err)
		}
		log.Printf("Loaded script with SHA: %s", sha)
	}
	return nil
}
