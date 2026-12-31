# Google Drive import worker server

The always-on server that copies files from Google Drive into clients' Libraries (`services/drive-worker`,
docs/DRIVE-IMPORT.md). It takes import jobs from the database and streams each file from Google straight into Cloudflare
R2, 16 MB at a time, so a 1 vCPU / 1 GB Ubuntu 24.04 server (about $6 a month at Vultr) is enough for 20 GB files. It
opens no ports and needs no domain.

| File | What |
|---|---|
| `setup.sh` | One-shot setup: 2 GB swap, Docker, firewall (SSH only), read-only deploy key, settings file, build, start. Safe to re-run. |
| `update.sh` | Pull the latest `main`, rebuild, restart. |
| `docker-compose.yml` | The worker, memory-capped; restarts on failure and after reboots. |
| `.env.example` | Every setting it reads. The real file is `/opt/asr/deploy/drive-worker/.env` on the server. |

## Before you start

1. The migrations `1501_library_storage`, `1502_library_storage_fns` and `1505_drive_import_hardening` are applied to
   production. 1505 must be there before the worker is updated to the code that uses it.
2. Cloudflare R2 is on (docs/R2.md).
3. The Google OAuth client exists and its id and secret are in Vercel (docs/DRIVE-IMPORT.md "Google setup").

## Setup (from your own computer, in a checkout of this repository)

```bash
ssh root@SERVER 'bash -s' < deploy/drive-worker/setup.sh
```

1. The first run installs everything and prints a **deploy key**. Add it in GitHub → repository → Settings → Deploy keys
   (read-only), and run the command again.
2. The second run makes the settings file and lists what to fill in, with the same values as in Vercel:

   ```bash
   ssh -t root@SERVER nano /opt/asr/deploy/drive-worker/.env
   ```

3. Run the setup command a third time. It builds and starts the worker and ends with
   "The Drive import worker is running."

On the WhatsApp worker's server, which already has `/opt/asr` and a deploy key, step 1 is skipped. A server of its own is
better there: a big import can use all of the network and memory. It can share the 8 GB server of the meeting notetaker
(deploy/meeting-bot/README.md "Day to day").

## Day to day

After a merge that changes the import code:

```bash
ssh root@SERVER 'bash -s' < deploy/drive-worker/update.sh
```

What it's doing:

```bash
ssh root@SERVER 'cd /opt/asr/deploy/drive-worker && docker compose logs --tail 100'
```

- Restarting is safe at any time. An import in progress carries on by itself, and a big file from the parts that already
  arrived.
- Two workers can run at once: each import is held by one of them.
- It ends itself and Docker starts it again when the database doesn't answer for 3 minutes or an import stands still for 8
  ("starting over" in the logs; docs/DRIVE-IMPORT.md "When something goes wrong"). Now and then is fine; again and again
  means the database can't be reached: check `DATABASE_URL` and Supabase.
- Logs hold import ids and error texts, never tokens or file contents.
