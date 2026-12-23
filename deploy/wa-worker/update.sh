#!/usr/bin/env bash
# Updates the WhatsApp worker to the latest main: pulls the images GitHub Actions built (nothing is built here) and
# recreates only the containers whose image or settings changed (WhatsApp logins are kept: they live in
# /var/lib/asr-wa-worker/data on this server). From your computer:  ssh root@SERVER 'bash -s' < deploy/wa-worker/update.sh
# Exit code 75: GitHub is still building the images for main; nothing was changed, run it again in a few minutes.
set -euo pipefail
DIR=/opt/asr
# Docker's registry login is in root's home, and systemd services start without HOME.
export HOME="${HOME:-/root}"
export GIT_SSH_COMMAND="ssh -i /root/.ssh/asr_deploy -o IdentitiesOnly=yes"
git -C "$DIR" fetch -q origin main && git -C "$DIR" reset -q --hard origin/main
cd "$DIR/deploy/wa-worker"
bash docker-config.sh </dev/null
. ./images.sh
# whatsmeow's SQLite store (the worker runs as uid 65532 and needs to own it).
DATA=/var/lib/asr-wa-worker/data
mkdir -p "$DATA" && chown 65532:65532 "$DATA" && chmod 700 "$DATA"
pulled=0
pull_images "$DIR" || pulled=$?
[ "$pulled" != 0 ] || docker compose up -d --remove-orphans </dev/null
# Each new "latest" leaves the one before it untagged: remove those, so old images never fill the disk.
docker image prune -f >/dev/null
[ "$pulled" = 0 ] || exit "$pulled"
HEALTH="https://$(grep -E '^WORKER_DOMAIN=' .env | cut -d= -f2-)/health"
# Wait up to 30 s for the new worker to answer.
for _ in $(seq 1 30); do
  if curl -fsS --max-time 3 "$HEALTH" 2>/dev/null; then echo " <- worker is up"; exit 0; fi
  sleep 1
done
echo "The worker didn't answer $HEALTH within 30 s. Logs: docker compose logs --tail 80 worker" >&2
exit 1
