#!/usr/bin/env bash
# Turns on automatic updates of the WhatsApp worker (auto-update.sh, every 5 minutes). Run once on the server as root,
# right after an update (update.sh), so the version running now is recorded as the deployed one:
#   bash /opt/asr/deploy/wa-worker/install-auto-update.sh
# Running it again is harmless. To turn it off: systemctl disable --now asr-wa-worker-update.timer
set -euo pipefail
DIR=/opt/asr
STATE=/var/lib/asr-wa-worker
mkdir -p "$STATE"
[ -s "$STATE/deployed" ] || git -C "$DIR" rev-parse HEAD > "$STATE/deployed"

cat > /etc/systemd/system/asr-wa-worker-update.service <<EOF
[Unit]
Description=Update the ASR WhatsApp worker from main
Wants=network-online.target
After=network-online.target docker.service

[Service]
Type=oneshot
ExecStart=/bin/bash $DIR/deploy/wa-worker/auto-update.sh
TimeoutStartSec=45min
EOF

cat > /etc/systemd/system/asr-wa-worker-update.timer <<'EOF'
[Unit]
Description=Check for WhatsApp worker updates every 5 minutes

[Timer]
OnBootSec=3min
OnUnitInactiveSec=5min
RandomizedDelaySec=30

[Install]
WantedBy=timers.target
EOF

systemctl daemon-reload
systemctl enable --now asr-wa-worker-update.timer >/dev/null
echo "Automatic worker updates are on (running $(git -C "$DIR" log --oneline -1))."
echo "See what they did: journalctl -u asr-wa-worker-update -n 50"
