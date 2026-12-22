#!/usr/bin/env bash
# Updates the Drive import worker to the latest main and restarts it. An import that's running carries on after about two
# minutes, from the parts that arrived. From your computer:  ssh root@SERVER 'bash -s' < deploy/drive-worker/update.sh
set -euo pipefail
DIR=/opt/asr
export GIT_SSH_COMMAND="ssh -i /root/.ssh/asr_deploy -o IdentitiesOnly=yes"
git -C "$DIR" fetch -q origin main && git -C "$DIR" reset -q --hard origin/main
cd "$DIR/deploy/drive-worker"
docker compose up -d --build --remove-orphans
docker image prune -f >/dev/null
sleep 5
docker compose logs --tail 5
