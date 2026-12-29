#!/usr/bin/env bash
# Updates the notetaker to the latest main and restarts it. It leaves the meetings it's in and hands in what it recorded so
# far, so run this when nothing is being recorded. From your computer:  ssh root@SERVER 'bash -s' < deploy/meeting-bot/update.sh
set -euo pipefail
DIR=/opt/asr
export GIT_SSH_COMMAND="ssh -i /root/.ssh/asr_deploy -o IdentitiesOnly=yes"
git -C "$DIR" fetch -q origin main && git -C "$DIR" reset -q --hard origin/main
cd "$DIR/deploy/meeting-bot"
docker compose up -d --build --remove-orphans
docker image prune -f >/dev/null
sleep 5
docker compose logs --tail 5
