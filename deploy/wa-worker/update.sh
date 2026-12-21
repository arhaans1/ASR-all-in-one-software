#!/usr/bin/env bash
# Updates the WhatsApp worker to the latest main and restarts it (WhatsApp logins are kept: they live in
# /var/lib/asr-wa-worker/data on this server). From your computer:  ssh root@SERVER 'bash -s' < deploy/wa-worker/update.sh
set -euo pipefail
DIR=/opt/asr
export GIT_SSH_COMMAND="ssh -i /root/.ssh/asr_deploy -o IdentitiesOnly=yes"
git -C "$DIR" fetch -q origin main && git -C "$DIR" reset -q --hard origin/main
cd "$DIR/deploy/wa-worker"
# whatsmeow's SQLite store (the worker runs as uid 65532 and needs to own it).
DATA=/var/lib/asr-wa-worker/data
mkdir -p "$DATA" && chown 65532:65532 "$DATA" && chmod 700 "$DATA"
docker compose up -d --build --remove-orphans
docker image prune -f >/dev/null
HEALTH="https://$(grep -E '^WORKER_DOMAIN=' .env | cut -d= -f2-)/health"
# Wait up to 30 s for the new worker to answer.
for _ in $(seq 1 30); do
  if curl -fsS --max-time 3 "$HEALTH" 2>/dev/null; then echo " <- worker is up"; exit 0; fi
  sleep 1
done
echo "The worker didn't answer $HEALTH within 30 s. Logs: docker compose logs --tail 80 worker" >&2
exit 1
