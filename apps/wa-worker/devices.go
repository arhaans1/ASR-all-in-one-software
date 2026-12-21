package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"go.mau.fi/whatsmeow/store/sqlstore"
	"go.mau.fi/whatsmeow/types"
	waLog "go.mau.fi/whatsmeow/util/log"
	_ "modernc.org/sqlite" // pure Go: no CGO
)

// DeviceDB is the worker's own SQLite file (WA_DATA_DIR/whatsmeow.db): whatsmeow's login, Signal and LID keys for
// every linked number, recently sent messages (for recipients' retry receipts), and which channel each number is.
type DeviceDB struct {
	DB        *sql.DB
	Container *sqlstore.Container
}

// OpenDeviceDB opens (and creates or upgrades) the store with foreign keys on and WAL, so a crash or restart keeps it.
func OpenDeviceDB(ctx context.Context, dir string, log waLog.Logger) (*DeviceDB, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, fmt.Errorf("WA_DATA_DIR %s: %w", dir, err)
	}
	path := filepath.Join(dir, "whatsmeow.db")
	dsn := "file:" + path + "?_pragma=foreign_keys(1)&_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)&_pragma=busy_timeout(15000)&_txlock=immediate"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(8)
	var fk int
	if err := db.QueryRowContext(ctx, "PRAGMA foreign_keys").Scan(&fk); err != nil || fk != 1 {
		db.Close()
		return nil, errors.New("SQLite foreign keys are off")
	}
	container := sqlstore.NewWithDB(db, "sqlite3", log)
	if err := container.Upgrade(ctx); err != nil {
		db.Close()
		return nil, fmt.Errorf("upgrading the whatsmeow store: %w", err)
	}
	if _, err := db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS asr_channels (
		channel_id TEXT PRIMARY KEY,
		jid        TEXT NOT NULL,
		linked_at  INTEGER NOT NULL DEFAULT (unixepoch())
	)`); err != nil {
		db.Close()
		return nil, err
	}
	_ = os.Chmod(path, 0o600)
	return &DeviceDB{DB: db, Container: container}, nil
}

// ChannelJID is the linked number's device id for a channel (empty when it has none).
func (d *DeviceDB) ChannelJID(ctx context.Context, channelID string) (types.JID, error) {
	var raw string
	err := d.DB.QueryRowContext(ctx, `SELECT jid FROM asr_channels WHERE channel_id = ?`, channelID).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return types.JID{}, nil
	}
	if err != nil {
		return types.JID{}, err
	}
	return types.ParseJID(raw)
}

func (d *DeviceDB) SetChannelJID(ctx context.Context, channelID string, jid types.JID) error {
	_, err := d.DB.ExecContext(ctx, `INSERT INTO asr_channels (channel_id, jid) VALUES (?, ?)
		ON CONFLICT (channel_id) DO UPDATE SET jid = excluded.jid, linked_at = unixepoch()`, channelID, jid.String())
	return err
}

func (d *DeviceDB) ForgetChannel(ctx context.Context, channelID string) error {
	_, err := d.DB.ExecContext(ctx, `DELETE FROM asr_channels WHERE channel_id = ?`, channelID)
	return err
}

func (d *DeviceDB) Close() error { return d.DB.Close() }
