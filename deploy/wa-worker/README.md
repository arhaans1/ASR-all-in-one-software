# WhatsApp (QR) worker server

The always-on server that keeps clients' WhatsApp Web sessions (the Go worker, `apps/wa-worker/README.md`) and runs
the social planner's publisher (Node, `apps/worker/README.md`). Production: Vultr Mumbai, Ubuntu 24.04,
1 vCPU / 1 GB, `wa.asrmediapro.com`.

Nothing is built on the server: GitHub Actions builds the two images and the server pulls them from GitHub Container
Registry (GHCR). Building there grew Docker's build cache to 8.9 GB and `dockerd` to over 1 GB of memory.

| File | What |
|---|---|
| `setup.sh` | One-shot setup of a fresh Ubuntu 24.04 box: 2 GB swap, Docker, firewall (22/80/443), read-only deploy key, access to the images, secrets, pull, start, HTTPS check. Safe to re-run. |
| `update.sh` | Get the latest `main`, pull its images, recreate only the containers that changed, remove old images, then wait up to 30 s for `/health`. |
| `auto-update.sh` | Run by a timer every 5 minutes: updates the worker by itself after merges (see below). |
| `install-auto-update.sh` | Turns that timer on. Run once. |
| `images.sh` | What goes into each image, and whether an image already has a commit's code (used by the scripts and the workflow). |
| `docker-config.sh` | Docker's own settings (see "Docker's settings"). `update.sh` and `setup.sh` run it. |
| `docker-compose.build.yml` | Fallback: build the images locally instead of pulling them. |
| `docker-compose.yml` | The WhatsApp worker (`worker`, Go), the social publisher (`social`, Node) and Caddy (HTTPS). All memory-capped; all restart on failure and after reboots. |
| `Caddyfile` | Reverse proxy with automatic Let's Encrypt certificates. |
| `.env.example` | Every setting the worker reads. The real file is `/opt/asr/deploy/wa-worker/.env` on the server. |

## Setup (from your own computer, in a checkout of this repository)

```bash
ssh root@65.20.78.46 'bash -s' < deploy/wa-worker/setup.sh
```

The first run installs everything and prints up to four actions:

1. **Deploy key**: add the printed public key in GitHub → repository → Settings → Deploy keys
   (read-only).
2. **Access to the images**: see the next section.
3. **Encryption key**: `ssh root@65.20.78.46`, then `nano /opt/asr/deploy/wa-worker/.env` and
   fill `APP_ENCRYPTION_KEY=` with the same value as in Vercel.
4. **Database login**: run the printed `ALTER ROLE wa_worker WITH LOGIN PASSWORD '…';` line in
   Supabase → SQL Editor. (`wa_worker` can only call the server-only functions.)

Run the same command again. It pulls the images, starts the worker, waits for
`https://wa.asrmediapro.com/health`, and prints the `WHATSAPP_WORKER_SECRET` to add in Vercel
(Production, Sensitive). Redeploy the app. `WHATSAPP_WORKER_URL=https://wa.asrmediapro.com` is
already set in Vercel.

## Access to the images

`.github/workflows/wa-worker-images.yml` builds them on every push to `main` that touches their code (or by hand:
Actions → WhatsApp worker images → Run workflow, which always builds both) and tags them `latest` and with the commit:

- `ghcr.io/arhaans1/asr-wa-worker` (`apps/wa-worker`)
- `ghcr.io/arhaans1/asr-social-worker` (`apps/worker`, with `packages/core` and `packages/db` inside)

An image whose own files didn't change isn't built again, so a change to one doesn't restart the other.

New GHCR packages are private, so the server logs in **once**, with a token that can only read packages:

1. GitHub → Settings → Developer settings → Personal access tokens → **Tokens (classic)** → Generate new token
   (classic). Tick only **`read:packages`** (GHCR doesn't take fine-grained tokens).
2. Log the server in, and paste the token when it asks for the password:

```bash
ssh -t root@65.20.78.46 docker login ghcr.io -u arhaans1
```

Docker keeps the login in `/root/.docker/config.json`. When the token expires, updates fail with "denied" or
"unauthorized" (the running worker isn't affected): make a new token and log in again.

## Moving a server that built its own images

Once, after the first run of the workflow on `main` is green:

1. Log the server in to GHCR (above).
2. Update it. This also puts Docker's settings in place:

```bash
ssh root@65.20.78.46 'bash -s' < deploy/wa-worker/update.sh
```

3. Remove the old build cache and the images built there:

```bash
ssh root@65.20.78.46 'docker builder prune -af; docker image rm wa-worker-worker wa-worker-social; docker system df'
```

If automatic updates are on, they try this by themselves after the merge. Until the server is logged in they fail and the
old containers keep running.

## Automatic updates

Once turned on, the server keeps the worker on the latest `main` by itself: a systemd timer runs `auto-update.sh` every
5 minutes. It fetches `main` with the server's read-only deploy key (no server key is stored in GitHub) and:

- **the workers' own files changed** (`apps/wa-worker`, `apps/worker`, `docker-compose.yml`, `Caddyfile`, the lockfile): runs `update.sh`
  within about 5 minutes;
- **only shared code changed** (`packages/core`, `packages/db`): waits for 21:00 UTC (02:30 IST), so merges elsewhere in
  the app restart WhatsApp at most once a day;
- **nothing the worker uses changed**: moves the checkout to `main` without an update.

GitHub needs a few minutes to build the images after a merge. Until they are there the running version stays, and the
timer looks again 5 minutes later ("The images for … aren't ready yet"). If it keeps saying that, the build failed: see
the repository's Actions → WhatsApp worker images. A failed update is tried again at most once an hour. WhatsApp logins are kept (see "WhatsApp logins" below).

Turn it on once, in the server's console as root (it updates first, then installs the timer):

```bash
cd /opt/asr && GIT_SSH_COMMAND="ssh -i /root/.ssh/asr_deploy -o IdentitiesOnly=yes" git fetch -q origin main && git reset -q --hard origin/main && cd deploy/wa-worker && bash update.sh && bash install-auto-update.sh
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

## Going back to an earlier version

Every image also has its commit as a tag (GitHub → the repository → Packages). Put the one to run in
`/opt/asr/deploy/wa-worker/.env`:

```
WA_WORKER_IMAGE=ghcr.io/arhaans1/asr-wa-worker:<full commit id>
```

(`SOCIAL_WORKER_IMAGE` for the social publisher), then on the server:

```bash
cd /opt/asr/deploy/wa-worker && docker compose up -d
```

Updates keep that image until the line is removed.

## Building without GHCR

If GHCR or Actions is down, or to try a change on your own computer:

```bash
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

The next update goes back to the published images.

## Docker's settings

`docker-config.sh` keeps these in place (other settings in `daemon.json` are kept, the old file is saved as
`daemon.json.bak`) and restarts Docker only when something changed. It turns live-restore on first, so WhatsApp stays
connected through that restart.

| Where | What |
|---|---|
| `/etc/docker/daemon.json` | `live-restore` (containers survive a Docker restart), json-file logs of 3 x 10 MB, build cache of at most 1 GB |
| `/etc/systemd/system/docker.service.d/asr-memory.conf` | `GOMEMLIMIT=200MiB` for `dockerd` |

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
