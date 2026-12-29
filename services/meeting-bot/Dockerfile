# The meeting notetaker. Build from the repository root:
#   docker build -f services/meeting-bot/Dockerfile -t asr-meeting-bot .
# Playwright's own image: a Chromium that fits, and everything it needs. Its version is playwright-core's in package.json
# (test/turns.test.ts checks that they match).
FROM mcr.microsoft.com/playwright:v1.63.0-noble
ENV NODE_ENV=production
# A screen that isn't there (Xvfb), sound without a sound card, and the recorder.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg pulseaudio pulseaudio-utils xvfb \
  && rm -rf /var/lib/apt/lists/*
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
# pnpm applies these to dependencies while installing (patchedDependencies in pnpm-workspace.yaml).
COPY patches patches/
COPY services/meeting-bot/package.json services/meeting-bot/
RUN pnpm install --frozen-lockfile --prod --filter "@asr/meeting-bot"
WORKDIR /app/services/meeting-bot
RUN useradd --create-home --uid 10001 bot && mkdir -p /data && chown bot:bot /data
COPY services/meeting-bot/src src
COPY services/meeting-bot/entrypoint.sh /entrypoint.sh
RUN chmod 755 /entrypoint.sh
USER bot
VOLUME /data
ENTRYPOINT ["/entrypoint.sh"]
