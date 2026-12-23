#!/usr/bin/env bash
# Keeps Docker itself small on the 1 GB server. update.sh and setup.sh run it; it does nothing when all is in place.
#   /etc/docker/daemon.json (other settings there are kept):
#     live-restore   containers keep running while Docker restarts or is upgraded
#     log rotation   3 files of 10 MB per container
#     builder GC     at most 1 GB of build cache (nothing is normally built here)
#   a systemd drop-in: GOMEMLIMIT=200MiB, so dockerd's Go runtime frees memory instead of growing into swap
set -euo pipefail
CONF=/etc/docker/daemon.json
DROPIN=/etc/systemd/system/docker.service.d/asr-memory.conf

mkdir -p "$(dirname "$CONF")" "$(dirname "$DROPIN")"
new=$(mktemp)
trap 'rm -f "$new"' EXIT
# defaultKeepStorage is the cap up to Docker 27; from 28 on it only reserves space and defaultMaxUsedSpace is the cap.
python3 - "$CONF" > "$new" <<'PY'
import json, os, sys
path = sys.argv[1]
text = open(path).read() if os.path.exists(path) else ""
conf = json.loads(text) if text.strip() else {}
conf["live-restore"] = True
conf["log-driver"] = "json-file"
conf["log-opts"] = {"max-size": "10m", "max-file": "3"}
conf["builder"] = {"gc": {"enabled": True, "defaultKeepStorage": "1GB", "defaultMaxUsedSpace": "1GB"}}
print(json.dumps(conf, indent=2))
PY
dropin=$'[Service]\nEnvironment=GOMEMLIMIT=200MiB'

if cmp -s "$new" "$CONF" && [ "$(cat "$DROPIN" 2>/dev/null)" = "$dropin" ]; then exit 0; fi

dockerd --validate --config-file "$new" >/dev/null
echo "Updating Docker's settings (live-restore, log rotation, 1 GB build cache, GOMEMLIMIT=200MiB)"
[ ! -f "$CONF" ] || cp "$CONF" "$CONF.bak"
install -m 644 "$new" "$CONF"
printf '%s\n' "$dropin" > "$DROPIN"
systemctl daemon-reload
# A reload turns live-restore on without stopping anything; only then is a restart (which the rest needs) safe for the
# running containers.
systemctl reload docker
for _ in $(seq 1 10); do
  [ "$(docker info -f '{{.LiveRestoreEnabled}}' 2>/dev/null)" = true ] && break
  sleep 1
done
systemctl restart docker
