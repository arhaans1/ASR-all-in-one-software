#!/usr/bin/env bash
# Updates the WhatsApp worker to the latest main and restarts it (WhatsApp logins are kept: they
# live in the database). From your computer:  ssh root@SERVER 'bash -s' < deploy/wa-worker/update.sh
set -euo pipefail
DIR=/opt/asr
export GIT_SSH_COMMAND="ssh -i /root/.ssh/asr_deploy -o IdentitiesOnly=yes"
git -C "$DIR" fetch -q origin main && git -C "$DIR" reset -q --hard origin/main
cd "$DIR/deploy/wa-worker"
docker compose up -d --build
docker image prune -f >/dev/null
sleep 5
curl -fsS "https://$(grep -E '^WORKER_DOMAIN=' .env | cut -d= -f2-)/health" && echo " <- worker is up"
