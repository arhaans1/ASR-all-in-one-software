// The WhatsApp (QR) worker, on whatsmeow (go.mau.fi/whatsmeow): one WhatsApp Web session per linked number.
//
// Needs: DATABASE_URL (the app's own database login), APP_ENCRYPTION_KEY (same as the app), WHATSAPP_WORKER_SECRET
// (24+ characters; same value in the app). Optional: PORT (8080), WA_DATA_DIR (/var/lib/asr-wa-worker: whatsmeow's
// SQLite store with the logins and Signal keys), WA_LOG_LEVEL (warn), WA_IMPORT_BAILEYS=off.
package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"go.mau.fi/whatsmeow/store"
	waLog "go.mau.fi/whatsmeow/util/log"
)

func main() {
	// The container's health check (the image has no shell or curl): wa-worker -healthcheck.
	if len(os.Args) > 1 && os.Args[1] == "-healthcheck" {
		os.Exit(healthcheck())
	}
	if err := run(); err != nil {
		log.Fatalf("[wa] %v", err)
	}
}

func run() error {
	log.SetFlags(0)
	secret := os.Getenv("WHATSAPP_WORKER_SECRET")
	for _, name := range []string{"DATABASE_URL", "APP_ENCRYPTION_KEY"} {
		if os.Getenv(name) == "" {
			return fmt.Errorf("%s is not set", name)
		}
	}
	if len(secret) < 24 {
		return errors.New("WHATSAPP_WORKER_SECRET must be at least 24 characters")
	}
	sealer, err := NewSealer(os.Getenv("APP_ENCRYPTION_KEY"))
	if err != nil {
		return err
	}
	dataDir := envOr("WA_DATA_DIR", "/var/lib/asr-wa-worker")
	level := strings.ToUpper(envOr("WA_LOG_LEVEL", "warn"))
	logf := func(format string, args ...any) { log.Print("[wa] " + Redact(fmt.Sprintf(format, args...))) }

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()

	// How the linked device shows on the phone (Linked devices), as before.
	store.SetOSInfo("ASR All-in-One", [3]uint32{1, 0, 0})

	devices, err := OpenDeviceDB(ctx, dataDir, NewLogger("store", level))
	if err != nil {
		return err
	}
	defer devices.Close()
	st, pool, err := NewPgStore(ctx, os.Getenv("DATABASE_URL"), sealer)
	if err != nil {
		return err
	}
	defer pool.Close()

	manager := NewManager(st, devices, sealer, logf, func(channelID string) waLog.Logger {
		return NewLogger("wa "+channelID[:8], level)
	})
	if os.Getenv("WA_IMPORT_BAILEYS") != "off" {
		manager.importLogin = func(ctx context.Context, channelID string) (*store.Device, error) {
			return ImportBaileysLogin(ctx, st, devices, channelID)
		}
	}

	port := envOr("PORT", "8080")
	srv := &http.Server{
		Addr:              ":" + port,
		Handler:           &Server{Sessions: manager, Store: st, Secret: secret, Sealer: sealer, Download: DownloadMedia(defaultMediaClient, MediaHost), Logf: logf},
		ReadHeaderTimeout: 10 * time.Second,
	}
	go func() {
		logf("worker (whatsmeow) listening on :%s", port)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logf("server stopped: %v", err)
			stop()
		}
	}()

	// Reconnect saved WhatsApp sessions; if the database isn't reachable yet, keep trying instead of crashing.
	go func() {
		for attempt := 1; ; attempt++ {
			err := manager.Resume(ctx)
			if err == nil || ctx.Err() != nil {
				return
			}
			wait := time.Duration(min(60, attempt*10)) * time.Second
			logf("couldn't load sessions (%v); retrying in %s", err, wait)
			select {
			case <-ctx.Done():
				return
			case <-time.After(wait):
			}
		}
	}()

	// The old worker's copies of sent messages in the database go after 7 days (whatsmeow keeps its own now).
	go func() {
		timer := time.NewTimer(time.Minute)
		defer timer.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-timer.C:
			}
			pctx, cancel := context.WithTimeout(ctx, time.Minute)
			if n, err := st.PruneSent(pctx, SentKeepDays); err != nil {
				logf("pruning sent-message copies failed: %v", err)
			} else if n > 0 {
				logf("pruned %d old sent-message copies", n)
			}
			cancel()
			timer.Reset(time.Hour)
		}
	}()

	<-ctx.Done()
	logf("shutting down")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = srv.Shutdown(shutdownCtx)
	manager.Shutdown()
	return nil
}

func healthcheck() int {
	client := &http.Client{Timeout: 4 * time.Second}
	res, err := client.Get("http://127.0.0.1:" + envOr("PORT", "8080") + "/health")
	if err != nil {
		return 1
	}
	res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return 1
	}
	return 0
}

func envOr(name, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(name)); v != "" {
		return v
	}
	return fallback
}

// Logger is whatsmeow's logger: lines at WA_LOG_LEVEL and above, with numbers taken out.
type Logger struct {
	module string
	min    int
}

var levels = map[string]int{"DEBUG": 0, "INFO": 1, "WARN": 2, "ERROR": 3}

func NewLogger(module, level string) waLog.Logger {
	min, ok := levels[level]
	if !ok {
		min = levels["WARN"]
	}
	return &Logger{module: module, min: min}
}

func (l *Logger) out(level, msg string, args []any) {
	if levels[level] < l.min {
		return
	}
	log.Printf("[%s] %s %s", l.module, level, Redact(fmt.Sprintf(msg, args...)))
}

func (l *Logger) Debugf(msg string, args ...any) { l.out("DEBUG", msg, args) }
func (l *Logger) Infof(msg string, args ...any)  { l.out("INFO", msg, args) }
func (l *Logger) Warnf(msg string, args ...any)  { l.out("WARN", msg, args) }
func (l *Logger) Errorf(msg string, args ...any) { l.out("ERROR", msg, args) }
func (l *Logger) Sub(module string) waLog.Logger {
	return &Logger{module: l.module + "/" + module, min: l.min}
}
