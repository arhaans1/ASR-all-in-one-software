# WhatsApp (QR) worker server

The always-on server that keeps clients' WhatsApp Web sessions (the Go worker, `apps/wa-worker/README.md`) and runs
the social planner's publisher (Node, `apps/worker/README.md`). Production: Vultr Mumbai, Ubuntu 24.04,
1 vCPU / 1 GB, `wa.asrmediapro.com`.

| File | What |
|---|---|
| `setup.sh` | One-shot setup of a fresh Ubuntu 24.04 box: 2 GB swap, Docker, firewall (22/80/443), read-only deploy key, secrets, build, start, HTTPS check. Safe to re-run. |
| `update.sh` | Pull the latest `main`, rebuild, restart, then wait up to 30 s for `/health`. |
| `auto-update.sh` | Run by a timer every 5 minutes: updates the worker by itself after merges (see below). |
| `install-auto-update.sh` | Turns that timer on. Run once. |
| `docker-compose.yml` | The WhatsApp worker (`worker`, Go), the social publisher (`social`, Node) and Caddy (HTTPS). All memory-capped; all restart on failure and after reboots. |
| `Caddyfile` | Reverse proxy with automatic Let's Encrypt certificates. |
| `.env.example` | Every setting the worker reads. The real file is `/opt/asr/deploy/wa-worker/.env` on the server. |

## Setup (from your own computer, in a checkout of this repository)

```bash
ssh root@65.20.78.46 'bash -s' < deploy/wa-worker/setup.sh
```

The first run installs everything and prints up to three actions:

1. **Deploy key**: add the printed public key in GitHub → repository → Settings → Deploy keys
   (read-only).
2. **Encryption key**: `ssh root@65.20.78.46`, then `nano /opt/asr/deploy/wa-worker/.env` and
   fill `APP_ENCRYPTION_KEY=` with the same value as in Vercel.
3. **Database login**: run the printed `ALTER ROLE wa_worker WITH LOGIN PASSWORD '…';` line in
   Supabase → SQL Editor. (`wa_worker` can only call the server-only functions.)

Run the same command again. It builds and starts the worker, waits for
`https://wa.asrmediapro.com/health`, and prints the `WHATSAPP_WORKER_SECRET` to add in Vercel
(Production, Sensitive). Redeploy the app. `WHATSAPP_WORKER_URL=https://wa.asrmediapro.com` is
already set in Vercel.

## Automatic updates

Once turned on, the server keeps the worker on the latest `main` by itself: a systemd timer runs `auto-update.sh` every
5 minutes. It fetches `main` with the server's read-only deploy key (no server key is stored in GitHub) and:

- **the workers' own files changed** (`apps/wa-worker`, `apps/worker`, `docker-compose.yml`, `Caddyfile`, the lockfile): runs `update.sh`
  within about 5 minutes;
- **only shared code changed** (`packages/core`, `packages/db`): waits for 21:00 UTC (02:30 IST), so merges elsewhere in
  the app restart WhatsApp at most once a day;
- **nothing the worker uses changed**: moves the checkout to `main` without a rebuild.

A failed update is tried again at most once an hour. WhatsApp logins are kept (see "WhatsApp logins" below).

Turn it on once, in the server's console as root (it updates first, then installs the timer):

```bash
cd /opt/asr && GIT_SSH_COMMAND="ssh -i /root/.ssh/asr_deploy -o IdentitiesOnly=yes" git fetch -q origin main && git reset -q --hard origin/main && cd deploy/wa-worker && docker compose up -d --build && docker image prune -f && bash /opt/asr/deploy/wa-worker/install-auto-update.sh
```

What it did: `journalctl -u asr-wa-worker-update -n 50`. Turn it off: `systemctl disable --now asr-wa-worker-update.timer`.

## WhatsApp logins

The worker keeps every linked number's login, Signal and LID keys in one SQLite file on this server:
`/var/lib/asr-wa-worker/data/whatsmeow.db` (owned by uid 65532, mode 600; `update.sh` creates the directory). Updates,
restarts and reboots keep it. **If that directory is lost (a new server, a wiped disk), every number needs a new QR**:
back it up with the server's snapshots, or copy it while the worker is stopped
(`docker compose stop worker`). Only one copy of the worker may run per number at a time: WhatsApp drops the other one.

Numbers linked by the old (Baileys) worker are imported once, the first time the new worker starts them, from the
login it kept in the database (`whatsapp_qr_auth`), so they don't need a new QR. If an import doesn't work, the number
shows "WhatsApp was unlinked" in the app and needs a new QR.

## Day to day


```bash
ssh root@65.20.78.46 'bash -s' < deploy/wa-worker/update.sh
```

```bash
ssh root@65.20.78.46 'cd /opt/asr/deploy/wa-worker && docker compose logs --tail 100 worker'
```

```bash
ssh root@65.20.78.46 'cd /opt/asr/deploy/wa-worker && docker compose logs --tail 100 social'
```

Never paste the values from `.env` into chats or tickets.
