# WhatsApp (QR) worker server

The always-on server that keeps clients' WhatsApp Web sessions (see `apps/worker/README.md` for
what it does). Production: Vultr Mumbai, Ubuntu 24.04, 1 vCPU / 1 GB, `wa.asrmediapro.com`.

| File | What |
|---|---|
| `setup.sh` | One-shot setup of a fresh Ubuntu 24.04 box: 2 GB swap, Docker, firewall (22/80/443), read-only deploy key, secrets, build, start, HTTPS check. Safe to re-run. |
| `update.sh` | Pull the latest `main`, rebuild, restart. |
| `docker-compose.yml` | The worker (memory-capped) and Caddy (HTTPS). Both restart on failure and after reboots. |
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

## Day to day

```bash
ssh root@65.20.78.46 'bash -s' < deploy/wa-worker/update.sh
```

```bash
ssh root@65.20.78.46 'cd /opt/asr/deploy/wa-worker && docker compose logs --tail 100 worker'
```

Never paste the values from `.env` into chats or tickets.
