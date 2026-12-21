# The social planner's publisher. Build from the repository root:
#   docker build -f apps/worker/Dockerfile -t asr-social .
FROM node:22-slim AS deps
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
# pnpm applies these to dependencies while installing (patchedDependencies in pnpm-workspace.yaml).
COPY patches patches/
COPY packages/db/package.json packages/db/
COPY packages/core/package.json packages/core/
COPY apps/worker/package.json apps/worker/
RUN pnpm install --frozen-lockfile --prod --filter "@asr/worker..."

FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps /app /app
COPY packages/db/src packages/db/src
COPY packages/core/src packages/core/src
COPY apps/worker/src apps/worker/src
USER node
WORKDIR /app/apps/worker
CMD ["node_modules/.bin/tsx", "src/main.ts"]
