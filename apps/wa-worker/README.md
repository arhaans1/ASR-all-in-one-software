# WhatsApp (QR) worker

A small always-on server, in Go on [whatsmeow](https://github.com/tulir/whatsmeow), that keeps one WhatsApp Web
session per linked number (a channel of kind `whatsapp_qr`; a client account can have several, docs/CONVERSATIONS.md
"WhatsApp (QR) numbers"). It replaced the Node / Baileys worker in Dec 2026: WhatsApp refused Baileys' answers to
recipients' retry receipts (`smax-invalid (479)`), so recipients kept seeing "Waiting for this message". whatsmeow
answers retries itself, the way WhatsApp's own clients do. The worker:

- shows the QR the client scans (Conversations → Channels → WhatsApp (QR)); the QR is WhatsApp's raw QR string, as
  before
- keeps every number's login, Signal and LID keys in a SQLite file on the server (`WA_DATA_DIR`, default
  `/var/lib/asr-wa-worker`; on the Mumbai server `/var/lib/asr-wa-worker/data`, deploy/wa-worker/README.md "WhatsApp
  logins"). It's pure Go (`modernc.org/sqlite`, no CGO), with WAL and foreign keys on, and mode 600. Restarts and
  redeploys don't need a new scan, and every linked number is reconnected at start
- imports a number the old worker had linked from the login it kept in the database (`whatsapp_qr_auth`, sealed with
  `APP_ENCRYPTION_KEY`) the first time it starts it, so those numbers don't need a new QR (`import_baileys.go`;
  `WA_IMPORT_BAILEYS=off` turns it off)
- puts incoming messages into the unified inbox and updates delivered / read ticks; a chat WhatsApp addresses by
  private id (`@lid`) is matched to the phone number WhatsApp sends alongside it or keeps in its LID map. Incoming
  photos, videos, voice notes, documents and stickers get a sealed reference the app hands back to
  `POST /sessions/:id/media` to fetch the file (docs/CONVERSATIONS.md "Incoming WhatsApp files"); references the old
  worker made still open
- sends messages for the inbox and automations, and files from the inbox (photos, videos, voice notes, documents;
  `POST /sessions/:id/send-files` downloads each signed link first, see docs/CONVERSATIONS.md); group messages wait
  3–6 s (7–10 s with files) after the number's last one, 5 at most waiting
- keeps sent messages for 7 days (whatsmeow's retry buffer) and answers recipients' retry receipts with them. What
  happened to each retry (the newest 200 per number, in memory, ids and kinds of id only) is printed to the log as
  `retry <id> <step>: …` and served at `GET /sessions/:channelId/retries` with the worker secret:

```bash
curl -s -H "Authorization: Bearer $WHATSAPP_WORKER_SECRET" https://wa.asrmediapro.com/sessions/<channel id>/retries
```

Logs never show phone numbers, private ids or message text: long digit runs are replaced with `<id>`.

The app on Vercel calls it over HTTPS with a shared secret (`packages/core/src/whatsapp-qr.ts`). It needs no inbound
access from anyone else. It reads and writes the app's database only through the server-only functions as
`app_service` (`wa_qr_channels`, `wa_qr_set_state`, `record_inbound_message`, `wa_group_inbound`,
`set_inbound_media`, `update_message_status`, and `wa_auth_read` / `wa_auth_clear` / `wa_sent_prune` for the old
worker's rows).

> Unofficial: this uses WhatsApp Web, not Meta's API. WhatsApp can ban numbers that send bulk or unsolicited messages.
> Use it for replies and expected messages, not cold broadcasts.

## HTTP API

| Route | |
|---|---|
| `GET /health` | no auth: `{ "ok": true }` |
| `POST /sessions/:id/start` | start linking: `{ status, qr, phone, error }` (404 for a channel the app didn't create) |
| `GET /sessions/:id` | current status and QR |
| `POST /sessions/:id/logout` | unlink and forget |
| `GET /sessions/:id/groups` | `{ groups: [{ jid, name, size }] }` |
| `GET /sessions/:id/retries` | `{ engine: "whatsmeow", events: [{ at, step, id, detail }] }` |
| `POST /sessions/:id/send` | `{ to, text }` → `{ id }` (`to`: a phone with country code, or a group id `…@g.us`) |
| `POST /sessions/:id/send-files` | `{ to, text, files: [{ url, filename, contentType }] }` → `{ id }` |
| `POST /sessions/:id/media` | `{ kind, raw, maxBytes }` → the file's bytes (413 too big, 410 gone) |

Everything but `/health` needs `Authorization: Bearer $WHATSAPP_WORKER_SECRET`.

## Settings

| Name | |
|---|---|
| `DATABASE_URL` | the worker's own `wa_worker` login on the Supabase pooler |
| `APP_ENCRYPTION_KEY` | same as Vercel |
| `WHATSAPP_WORKER_SECRET` | 24+ characters, same as Vercel |
| `WA_DATA_DIR` | where the SQLite store lives (default `/var/lib/asr-wa-worker`) |
| `WA_LOG_LEVEL` | `warn` (default), `info` or `debug` |
| `WA_IMPORT_BAILEYS` | `off` stops importing the old worker's logins |
| `PORT` | 8080 |

Production server, its `.env` and updates: [`deploy/wa-worker/README.md`](../../deploy/wa-worker/README.md).

## Sizing

The server is 1 vCPU / 1 GB with a 2 GB swapfile. The worker container is capped at `mem_limit: 512m`
(`GOMEMLIMIT=400MiB`, deploy/wa-worker/docker-compose.yml); a whatsmeow session needs far less memory than a Baileys
one did. The app allows up to **5 numbers per client account** (`QR_NUMBER_LIMIT` in packages/core/src/whatsapp-qr.ts
and `app.whatsapp_qr_limit()`). Watch `docker stats`; if the server swaps a lot, move to a bigger one and raise the
limits. The app needs no change for that.

## Develop

Go 1.26 (the version in `go.mod`). whatsmeow is pinned to a commit at least 7 days old, like the npm packages
(`pnpm-workspace.yaml`).

```bash
cd apps/wa-worker
go vet ./... && go test -race ./...
```

`testdata/node-fixtures.json` was made with Node: a value sealed as `encryptSecret` does, an old worker's media
reference and an old worker's login (test keys and a made-up number). `TestPgStore` calls the database functions when
`WA_STORE_TEST_URL` points at a database with the app's migrations.

Run locally:

```bash
DATABASE_URL=… APP_ENCRYPTION_KEY=… WHATSAPP_WORKER_SECRET=… WA_DATA_DIR=./data go run .
```
