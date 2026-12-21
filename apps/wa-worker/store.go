package main

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// QrStatus is a channel's state as the app shows it.
type QrStatus string

const (
	StatusConnecting   QrStatus = "connecting"
	StatusQR           QrStatus = "qr"
	StatusConnected    QrStatus = "connected"
	StatusDisconnected QrStatus = "disconnected"
)

// MediaInfo is an incoming file the app's every-minute job saves (set_inbound_media).
type MediaInfo struct {
	Kind     string  `json:"kind"`
	MimeType string  `json:"mimeType"`
	Filename *string `json:"filename"`
	Raw      string  `json:"raw"`
}

// Channel is a WhatsApp (QR) channel the app created.
type Channel struct {
	ID     string
	Status string
}

// Store is everything the worker keeps in the app's database, through server-only functions (role app_service),
// exactly as apps/worker/src/store.ts did: nothing the app reads changes.
type Store interface {
	// Read returns stored values (decrypted) by key: the old worker's WhatsApp login, for the one-time import.
	Read(ctx context.Context, channelID string, keys []string) (map[string]string, error)
	Clear(ctx context.Context, channelID string) error
	PruneSent(ctx context.Context, days int) (int, error)
	SetState(ctx context.Context, channelID string, status QrStatus, phone, errMsg *string) error
	Channels(ctx context.Context) ([]Channel, error)
	Inbound(ctx context.Context, channelID, from string, name *string, body, providerID string) error
	GroupInbound(ctx context.Context, channelID, groupJID string, from, name *string, body, providerID string) error
	Receipt(ctx context.Context, providerID, status string) error
	InboundMedia(ctx context.Context, channelID, providerID string, media MediaInfo) error
}

type pgStore struct {
	pool   *pgxpool.Pool
	sealer *Sealer
}

// NewPgStore connects with DATABASE_URL (the app's own database login, which may assume app_service). Supabase's
// transaction pooler doesn't keep prepared statements, so statements go as simple queries.
func NewPgStore(ctx context.Context, url string, sealer *Sealer) (Store, *pgxpool.Pool, error) {
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		return nil, nil, fmt.Errorf("DATABASE_URL: %w", err)
	}
	cfg.ConnConfig.DefaultQueryExecMode = pgx.QueryExecModeSimpleProtocol
	cfg.MaxConns = 4
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, nil, err
	}
	return &pgStore{pool: pool, sealer: sealer}, pool, nil
}

// service runs fn in a transaction as app_service, as withService in packages/db does.
func (s *pgStore) service(ctx context.Context, fn func(pgx.Tx) error) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `select set_config('request.jwt.claims', '{"role":"service"}', true), set_config('role', 'app_service', true)`); err != nil {
			return err
		}
		return fn(tx)
	})
}

func (s *pgStore) exec(ctx context.Context, query string, args ...any) error {
	return s.service(ctx, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, query, args...)
		return err
	})
}

func (s *pgStore) Read(ctx context.Context, channelID string, keys []string) (map[string]string, error) {
	out := map[string]string{}
	if len(keys) == 0 {
		return out, nil
	}
	err := s.service(ctx, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `select key, encrypted_value from app.wa_auth_read($1::uuid, $2::text[])`, channelID, keys)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var key, sealed string
			if err := rows.Scan(&key, &sealed); err != nil {
				return err
			}
			if plain, err := s.sealer.Open(sealed); err == nil {
				out[key] = plain // a value sealed with another key counts as missing
			}
		}
		return rows.Err()
	})
	return out, err
}

func (s *pgStore) Clear(ctx context.Context, channelID string) error {
	return s.exec(ctx, `select app.wa_auth_clear($1::uuid)`, channelID)
}

func (s *pgStore) PruneSent(ctx context.Context, days int) (int, error) {
	var n int
	err := s.service(ctx, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `select coalesce(app.wa_sent_prune($1::int), 0)::int`, days).Scan(&n)
	})
	return n, err
}

func (s *pgStore) SetState(ctx context.Context, channelID string, status QrStatus, phone, errMsg *string) error {
	return s.exec(ctx, `select app.wa_qr_set_state($1::uuid, $2::text, $3::text, $4::text)`, channelID, string(status), phone, errMsg)
}

func (s *pgStore) Channels(ctx context.Context) ([]Channel, error) {
	var out []Channel
	err := s.service(ctx, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `select id::text, status::text from app.wa_qr_channels()`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var c Channel
			if err := rows.Scan(&c.ID, &c.Status); err != nil {
				return err
			}
			out = append(out, c)
		}
		return rows.Err()
	})
	return out, err
}

func (s *pgStore) Inbound(ctx context.Context, channelID, from string, name *string, body, providerID string) error {
	return s.exec(ctx, `select app.record_inbound_message($1::uuid, $2::text, $3::text, $4::text, $5::text)`, channelID, from, name, body, providerID)
}

func (s *pgStore) GroupInbound(ctx context.Context, channelID, groupJID string, from, name *string, body, providerID string) error {
	return s.exec(ctx, `select app.wa_group_inbound($1::uuid, $2::text, $3::text, $4::text, $5::text, $6::text)`, channelID, groupJID, from, name, body, providerID)
}

func (s *pgStore) Receipt(ctx context.Context, providerID, status string) error {
	return s.exec(ctx, `select app.update_message_status('whatsapp_qr', $1::text, $2::text, null)`, providerID, status)
}

func (s *pgStore) InboundMedia(ctx context.Context, channelID, providerID string, media MediaInfo) error {
	raw, err := json.Marshal(media)
	if err != nil {
		return err
	}
	return s.exec(ctx, `select app.set_inbound_media($1::uuid, $2::text, $3::jsonb)`, channelID, providerID, string(raw))
}
