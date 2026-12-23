#!/usr/bin/env bash
# One-shot setup of the WhatsApp (QR) worker on a fresh Ubuntu 24.04 server (1 GB RAM is enough).
#
# Run it from your own computer, as root on the server (nothing to copy first):
#   ssh root@SERVER 'bash -s' < deploy/wa-worker/setup.sh
#
# It is safe to run again. Each run does as much as it can, then tells you what's missing:
#   run 1: swap, Docker, firewall, a read-only GitHub deploy key, secrets  -> you add the key and the
#          values it prints, and log the server in to GitHub's image registry
#   run 2: clones the app, pulls the worker's images, starts it with HTTPS (Caddy + Let's Encrypt) and checks
#          https://$WORKER_DOMAIN/health
set -euo pipefail

DOMAIN="${WORKER_DOMAIN:-wa.asrmediapro.com}"
REPO="${REPO:-git@github.com:arhaans1/ASR-all-in-one-software.git}"
BRANCH="${BRANCH:-main}"
DIR=/opt/asr
ENV_FILE="$DIR/deploy/wa-worker/.env"
KEY=/root/.ssh/asr_deploy
PROJECT_REF=uizmnieoaojzckutudtt
POOLER_HOSTS=("aws-1-ap-southeast-1.pooler.supabase.com" "aws-0-ap-southeast-1.pooler.supabase.com")

say() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
todo() { printf '\n\033[1;33m%s\033[0m\n' "$*"; }
[ "$(id -u)" = 0 ] || { echo "Run as root."; exit 1; }
export DEBIAN_FRONTEND=noninteractive

# ── 1. Swap (2 GB): Docker and WhatsApp sessions fit comfortably in 1 GB RAM + swap ──────────
if ! grep -q "^/swapfile" /proc/swaps; then
  say "Adding a 2 GB swapfile"
  fallocate -l 2G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=2048
  chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi
sysctl -q -w vm.swappiness=10 && echo 'vm.swappiness=10' > /etc/sysctl.d/99-asr-swap.conf

# ── 2. Packages, Docker, firewall ──────────────────────────────────────────────────────────
say "Installing packages"
apt-get update -qq
apt-get install -y -qq ca-certificates curl git openssl ufw postgresql-client unattended-upgrades >/dev/null
if ! command -v docker >/dev/null; then
  say "Installing Docker"
  curl -fsSL https://get.docker.com | sh >/dev/null
fi
systemctl enable --now docker >/dev/null
say "Firewall: SSH, HTTP, HTTPS only"
ufw allow OpenSSH >/dev/null && ufw allow 80/tcp >/dev/null && ufw allow 443/tcp >/dev/null
ufw --force enable >/dev/null

# ── 3. Read-only access to the (private) repository ─────────────────────────────────────────
mkdir -p /root/.ssh && chmod 700 /root/.ssh
[ -f "$KEY" ] || ssh-keygen -q -t ed25519 -N "" -C "wa-worker@$(hostname)" -f "$KEY"
grep -q github.com /root/.ssh/known_hosts 2>/dev/null || ssh-keyscan -t ed25519 github.com >> /root/.ssh/known_hosts 2>/dev/null
export GIT_SSH_COMMAND="ssh -i $KEY -o IdentitiesOnly=yes"
if ! git ls-remote "$REPO" >/dev/null 2>&1; then
  todo "ACTION 1: add this server's deploy key to GitHub (read-only), then run this script again.
  GitHub → arhaans1/ASR-all-in-one-software → Settings → Deploy keys → Add deploy key
  Title: wa-worker   Allow write access: leave OFF   Key:
$(cat "$KEY.pub")"
  NEED_RERUN=1
else
  if [ -d "$DIR/.git" ]; then
    say "Updating the app code"
    git -C "$DIR" fetch -q origin "$BRANCH" && git -C "$DIR" checkout -q "$BRANCH" && git -C "$DIR" reset -q --hard "origin/$BRANCH"
  else
    say "Cloning the app code to $DIR"
    git clone -q --depth 50 --branch "$BRANCH" "$REPO" "$DIR"
  fi
fi

# ── 4. Read-only access to the images (one time) ────────────────────────────────────────────
# GitHub Actions builds them (.github/workflows/wa-worker-images.yml); a new GHCR package is private.
for image in asr-wa-worker asr-social-worker; do
  if ! docker manifest inspect "ghcr.io/arhaans1/$image:latest" >/dev/null 2>&1 </dev/null; then
    todo "ACTION 2: this server can't read ghcr.io/arhaans1/$image. Log it in once, with a token that can only read packages:
  GitHub → your picture → Settings → Developer settings → Personal access tokens → Tokens (classic)
  → Generate new token (classic) → tick only read:packages. Then, from your own computer:
  ssh -t root@SERVER docker login ghcr.io -u arhaans1      # paste the token as the password
  (Already logged in? Then the images don't exist yet: GitHub → Actions → WhatsApp worker images → Run workflow.)"
    NEED_RERUN=1
    break
  fi
done

# ── 5. Settings (.env) ─────────────────────────────────────────────────────────────────────
mkdir -p "$(dirname "$ENV_FILE")"
if [ ! -f "$ENV_FILE" ]; then
  say "Creating $ENV_FILE with new secrets"
  umask 077
  cat > "$ENV_FILE" <<EOF
WORKER_DOMAIN=$DOMAIN
WA_DB_PASSWORD=$(openssl rand -hex 24)
DATABASE_URL=
APP_ENCRYPTION_KEY=
WHATSAPP_WORKER_SECRET=$(openssl rand -hex 32)
WA_LOG_LEVEL=warn
EOF
fi
chmod 600 "$ENV_FILE"
get() { grep -E "^$1=" "$ENV_FILE" | head -1 | cut -d= -f2-; }
set_var() { if grep -qE "^$1=" "$ENV_FILE"; then sed -i "s|^$1=.*|$1=$2|" "$ENV_FILE"; else echo "$1=$2" >> "$ENV_FILE"; fi; }

DB_PASS="$(get WA_DB_PASSWORD)"
if [ -z "$(get APP_ENCRYPTION_KEY)" ]; then
  todo "ACTION 3: put the app's encryption key in the worker's settings (same value as APP_ENCRYPTION_KEY in Vercel):
  nano $ENV_FILE      # fill in the APP_ENCRYPTION_KEY= line"
  NEED_RERUN=1
fi

# The database password is set on the Supabase side by you (it never leaves this server otherwise).
if [ -z "$(get DATABASE_URL)" ]; then
  FOUND=""
  for host in "${POOLER_HOSTS[@]}"; do
    if PGPASSWORD="$DB_PASS" PGCONNECT_TIMEOUT=8 psql "host=$host port=6543 dbname=postgres user=wa_worker.$PROJECT_REF sslmode=require" -tAc "select 1" >/dev/null 2>&1; then
      FOUND="$host"; break
    fi
  done
  if [ -n "$FOUND" ]; then
    set_var DATABASE_URL "postgresql://wa_worker.$PROJECT_REF:$DB_PASS@$FOUND:6543/postgres"
    say "Database login works ($FOUND)"
  else
    todo "ACTION 4: let the worker's database login in. In Supabase → SQL Editor, run this one line:
  ALTER ROLE wa_worker WITH LOGIN PASSWORD '$DB_PASS';"
    NEED_RERUN=1
  fi
fi

if [ "${NEED_RERUN:-0}" = 1 ]; then
  todo "Then run the same command again:  ssh root@SERVER 'bash -s' < deploy/wa-worker/setup.sh"
  exit 0
fi

# ── 6. DNS check, pull and start ──────────────────────────────────────────────────────────
MY_IP="$(curl -fsS4 https://api.ipify.org || true)"
DNS_IP="$(getent ahostsv4 "$DOMAIN" | awk 'NR==1{print $1}' || true)"
if [ -n "$MY_IP" ] && [ "$MY_IP" != "$DNS_IP" ]; then
  todo "Warning: $DOMAIN points to ${DNS_IP:-nothing}, but this server is $MY_IP. HTTPS needs the A record to point here."
fi

say "Pulling and starting the worker"
# whatsmeow's SQLite store: the WhatsApp logins (the worker runs as uid 65532).
mkdir -p /var/lib/asr-wa-worker/data && chown 65532:65532 /var/lib/asr-wa-worker/data && chmod 700 /var/lib/asr-wa-worker/data
cd "$DIR/deploy/wa-worker"
# Docker's own settings: live-restore, log rotation, a small build cache, a memory limit for dockerd.
bash docker-config.sh </dev/null
. ./images.sh
pulled=0
pull_images "$DIR" || pulled=$?
if [ "$pulled" = 75 ]; then
  todo "GitHub is still building the images (Actions → WhatsApp worker images). Run this again in a few minutes."
  exit 1
fi
[ "$pulled" = 0 ] || exit "$pulled"
docker compose up -d --remove-orphans </dev/null
docker image prune -f >/dev/null

say "Waiting for https://$DOMAIN/health"
for _ in $(seq 1 40); do
  if curl -fsS "https://$DOMAIN/health" >/dev/null 2>&1; then
    printf '\n\033[1;32mThe worker is up: https://%s/health\033[0m\n' "$DOMAIN"
    todo "LAST STEP: in Vercel (Settings → Environment Variables, Production), add as Sensitive:
  WHATSAPP_WORKER_SECRET = $(get WHATSAPP_WORKER_SECRET)
(WHATSAPP_WORKER_URL = https://$DOMAIN is already set.) Then redeploy the app."
    exit 0
  fi
  sleep 6
done
echo "The worker didn't answer over HTTPS yet. Check the logs:"
echo "  cd $DIR/deploy/wa-worker && docker compose logs --tail 80"
exit 1
