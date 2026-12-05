# WhatsApp (QR) worker. Build from the repository root:
#   docker build -f apps/worker/Dockerfile -t asr-whatsapp-worker .
# The full node image has git (Baileys pulls one dependency straight from GitHub).
FROM node:22 AS deps
RUN git config --global url."https://github.com/".insteadOf "ssh://git@github.com/" \
  && git config --global --add url."https://github.com/".insteadOf "git@github.com:" \
  && corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
# pnpm applies these to dependencies while installing (patchedDependencies in pnpm-workspace.yaml).
COPY patches patches/
COPY packages/db/package.json packages/db/
COPY packages/core/package.json packages/core/
COPY apps/worker/package.json apps/worker/
RUN pnpm install --frozen-lockfile --prod --filter "@asr/worker..."

FROM node:22-slim
ENV NODE_ENV=production PORT=8080
WORKDIR /app
COPY --from=deps /app /app
COPY packages/db/src packages/db/src
COPY packages/core/src packages/core/src
COPY apps/worker/src apps/worker/src
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
WORKDIR /app/apps/worker
CMD ["node_modules/.bin/tsx", "src/main.ts"]
