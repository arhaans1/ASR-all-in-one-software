#!/bin/sh
# A screen and a sound server for the browsers, then the bot itself.
set -e
export XDG_RUNTIME_DIR=/tmp/bot-run DISPLAY=:99
rm -rf "$XDG_RUNTIME_DIR" /tmp/.X99-lock
mkdir -m 700 -p "$XDG_RUNTIME_DIR"
pulseaudio --daemonize=yes --exit-idle-time=-1 --disallow-exit --log-level=error
Xvfb :99 -screen 0 1280x800x24 -nolisten tcp >/dev/null 2>&1 &
sleep 1
exec node_modules/.bin/tsx src/main.ts
