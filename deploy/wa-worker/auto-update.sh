#!/usr/bin/env bash
# Keeps the WhatsApp worker on the latest main by itself. A systemd timer runs this every 5 minutes (set up once with
# install-auto-update.sh). Each run fetches main and:
#   - the worker's own files changed (apps/wa-worker, apps/worker, their Docker setup here, the lockfile): runs update.sh now;
#   - only shared code changed (packages/core, packages/db): waits for the quiet hour (21:00 UTC, 02:30 IST), so merges
#     elsewhere in the app restart WhatsApp at most once a day;
#   - nothing the worker uses changed: moves the checkout to main without an update.
# update.sh pulls the images GitHub Actions built. While they are still being built (exit code 75) the running version
# stays and the next run looks again. A failed update is tried again at most once an hour.
# Log: journalctl -u asr-wa-worker-update -n 50
# Everything runs inside main(), which bash reads in full first: the checkout (this file too) is reset while it runs.
main() {
  set -euo pipefail
  local dir=${ASR_DIR:-/opt/asr} state=${ASR_STATE_DIR:-/var/lib/asr-wa-worker} night=${NIGHT_HOUR_UTC:-21}
  local update=${ASR_UPDATE_CMD:-"bash $dir/deploy/wa-worker/update.sh"}
  [ -f /root/.ssh/asr_deploy ] && export GIT_SSH_COMMAND="ssh -i /root/.ssh/asr_deploy -o IdentitiesOnly=yes"
  mkdir -p "$state"
  exec 9>"$state/lock"
  flock -n 9 || { echo "An update is already running."; return 0; }

  git -C "$dir" fetch -q origin main
  local target deployed failed reason="" result=0
  target=$(git -C "$dir" rev-parse origin/main)
  deployed=$(cat "$state/deployed" 2>/dev/null || true)
  [ "$deployed" = "$target" ] && return 0

  local worker=(apps/wa-worker apps/worker deploy/wa-worker/docker-compose.yml deploy/wa-worker/Caddyfile
    deploy/wa-worker/docker-config.sh pnpm-lock.yaml pnpm-workspace.yaml patches)
  local shared=(packages/core packages/db package.json tsconfig.base.json)
  if [ -z "$deployed" ] || ! git -C "$dir" cat-file -e "$deployed^{commit}" 2>/dev/null; then
    reason="no record of the running version"
  elif [ -n "$(git -C "$dir" diff --name-only "$deployed" "$target" -- "${worker[@]}")" ]; then
    reason="worker changes"
  elif [ -n "$(git -C "$dir" diff --name-only "$deployed" "$target" -- "${shared[@]}")" ]; then
    # Shared code only: wait for the quiet hour. The checkout stays put so the change is still seen then.
    [ "$((10#$(date -u +%H)))" -eq "$((10#$night))" ] || return 0
    reason="shared code changes"
  fi

  if [ -z "$reason" ]; then
    git -C "$dir" reset -q --hard "$target"
    echo "$target" > "$state/deployed"
    echo "Main is at ${target:0:8}; nothing the worker uses changed."
    return 0
  fi

  # The same version failed before: try it again only in the first minutes of each hour.
  failed=$(cat "$state/failed" 2>/dev/null || true)
  if [ "$failed" = "$target" ] && [ "$(date -u +%M)" -ge 5 ]; then return 0; fi

  echo "Updating the worker to ${target:0:8} ($reason)."
  git -C "$dir" reset -q --hard "$target"
  $update || result=$?
  if [ "$result" = 75 ]; then
    echo "The images for ${target:0:8} aren't ready yet; looking again in 5 minutes."
  elif [ "$result" = 0 ]; then
    echo "$target" > "$state/deployed"
    rm -f "$state/failed"
    echo "The worker is on ${target:0:8}."
  else
    echo "$target" > "$state/failed"
    echo "The update to ${target:0:8} failed; trying again within the hour." >&2
    return 1
  fi
}
main "$@"
exit
