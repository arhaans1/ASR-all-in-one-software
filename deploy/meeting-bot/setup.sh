#!/usr/bin/env bash
# One-shot setup of the meeting notetaker on an Ubuntu 24.04 server (Hetzner Cloud, 4 vCPU / 8 GB), alone or next to the Drive import worker.
#
# Run it from your own computer, as root on the server (nothing to copy first):
#   ssh root@SERVER 'bash -s' < deploy/meeting-bot/setup.sh
#
# It is safe to run again. Run 1 prepares the server and tells you what to fill in; run 2 builds and starts the bot.
set -euo pipefail

REPO="${REPO:-git@github.com:arhaans1/ASR-all-in-one-software.git}"
BRANCH="${BRANCH:-main}"
DIR=/opt/asr
ENV_FILE="$DIR/deploy/meeting-bot/.env"
KEY=/root/.ssh/asr_deploy
NEEDED=(MEETING_BOT_SECRET)

say() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
todo() { printf '\n\033[1;33m%s\033[0m\n' "$*"; }
[ "$(id -u)" = 0 ] || { echo "Run as root."; exit 1; }
export DEBIAN_FRONTEND=noninteractive

if ! swapon --show | grep -q /swapfile; then
  say "Adding a 2 GB swapfile"
  fallocate -l 2G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=2048
  chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

say "Installing packages"
apt-get update -qq
apt-get install -y -qq ca-certificates curl git ufw unattended-upgrades >/dev/null
if ! command -v docker >/dev/null; then
  say "Installing Docker"
  curl -fsSL https://get.docker.com | sh >/dev/null
fi
systemctl enable --now docker >/dev/null

# The bot needs no open ports. An existing firewall is left as it is.
if ! ufw status | grep -q "Status: active"; then
  say "Firewall: SSH only"
  ufw allow OpenSSH >/dev/null && ufw --force enable >/dev/null
fi

mkdir -p /root/.ssh && chmod 700 /root/.ssh
[ -f "$KEY" ] || ssh-keygen -q -t ed25519 -N "" -C "meeting-bot@$(hostname)" -f "$KEY"
grep -q github.com /root/.ssh/known_hosts 2>/dev/null || ssh-keyscan -t ed25519 github.com >> /root/.ssh/known_hosts 2>/dev/null
export GIT_SSH_COMMAND="ssh -i $KEY -o IdentitiesOnly=yes"
if ! git ls-remote "$REPO" >/dev/null 2>&1; then
  todo "ACTION: add this server's deploy key to GitHub (read-only), then run this script again.
  GitHub → arhaans1/ASR-all-in-one-software → Settings → Deploy keys → Add deploy key
  Title: meeting-bot   Allow write access: leave OFF   Key:
$(cat "$KEY.pub")"
  exit 0
fi
if [ -d "$DIR/.git" ]; then
  say "Updating the app code"
  git -C "$DIR" fetch -q origin "$BRANCH" && git -C "$DIR" checkout -q "$BRANCH" && git -C "$DIR" reset -q --hard "origin/$BRANCH"
else
  say "Cloning the app code to $DIR"
  git clone -q --depth 50 --branch "$BRANCH" "$REPO" "$DIR"
fi

if [ ! -f "$ENV_FILE" ]; then
  umask 077
  cp "$DIR/deploy/meeting-bot/.env.example" "$ENV_FILE"
fi
chmod 600 "$ENV_FILE"
mkdir -p "$DIR/deploy/meeting-bot/secrets"
MISSING=()
for name in "${NEEDED[@]}"; do grep -qE "^$name=.+" "$ENV_FILE" || MISSING+=("$name"); done
if [ "${#MISSING[@]}" -gt 0 ]; then
  todo "ACTION: put MEETING_BOT_SECRET in the settings (the same value as in Vercel), then run this script again:
  nano $ENV_FILE
  Still empty: ${MISSING[*]}"
  exit 0
fi

say "Building and starting the notetaker (the first build takes several minutes)"
cd "$DIR/deploy/meeting-bot"
docker compose up -d --build --remove-orphans
docker image prune -f >/dev/null
sleep 12
docker compose logs --tail 20
if docker compose logs --tail 20 | grep -q "] ready:"; then
  printf '\n\033[1;32mThe meeting notetaker is running. It shows as online in the app within a minute.\033[0m\n'
else
  echo "It didn't start yet. Logs: cd $DIR/deploy/meeting-bot && docker compose logs --tail 80"
  exit 1
fi
