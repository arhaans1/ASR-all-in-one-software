#!/usr/bin/env bash
# Vercel's "Ignored Build Step" (vercel.json "ignoreCommand"): exit 0 skips the build, exit 1 builds.
# Build minutes are paid, so a deploy is built only when it can change what runs in production:
#   - previews are never built (only main deploys, see vercel.json "git.deploymentEnabled");
#   - production builds are skipped when every file changed since the last production deploy is docs, tests,
#     the e2e app, the WhatsApp worker, CI config or other files the web app never reads.
# Anything unclear (no previous deploy, its commit not in the clone, a redeploy of the same commit) builds.
set -u
# Vercel runs this from the project's root directory (apps/web), not the repository root: compare the whole repository.
cd "$(git rev-parse --show-toplevel)" || exit 1

if [ "${VERCEL_ENV:-}" != "production" ]; then
  echo "Skipping: not a production deploy (${VERCEL_ENV:-unknown})."
  exit 0
fi

prev="${VERCEL_GIT_PREVIOUS_SHA:-}"
head="${VERCEL_GIT_COMMIT_SHA:-HEAD}"
if [ -z "$prev" ]; then echo "Building: no previous production deploy to compare with."; exit 1; fi
if [ "$prev" = "$head" ]; then echo "Building: a redeploy of the same commit."; exit 1; fi
if ! git cat-file -e "${prev}^{commit}" 2>/dev/null; then
  git fetch --quiet --depth=100 origin "$prev" 2>/dev/null || true
fi
if ! git cat-file -e "${prev}^{commit}" 2>/dev/null; then
  echo "Building: the last deployed commit ${prev:0:7} isn't in this clone."
  exit 1
fi

# Paths the production build and the running app never read. Keep this list narrow: when in doubt, build.
# (packages/core/kb/*.md are help articles compiled into the app, so Markdown in general is NOT skipped.)
skip=(
  ':(exclude)docs/**'
  ':(exclude,glob)*.md'
  ':(exclude)apps/*/README.md'
  ':(exclude)deploy/**'
  ':(exclude)apps/e2e/**'
  ':(exclude)apps/worker/**'
  ':(exclude)skill-pack/**'
  ':(exclude).github/**'
  ':(exclude).claude/**'
  ':(exclude)scripts/perf/**'
  ':(exclude,glob)**/test/**'
  ':(exclude,glob)**/*.test.ts'
  ':(exclude,glob)**/*.test.tsx'
  ':(exclude).env.example'
)
changed=$(git diff --name-only "$prev" "$head" -- . "${skip[@]}")
if [ -z "$changed" ]; then
  echo "Skipping: only docs, tests or other non-app files changed since ${prev:0:7}:"
  git diff --name-only "$prev" "$head" | head -20
  exit 0
fi
echo "Building: app files changed since ${prev:0:7}, e.g.:"
echo "$changed" | head -10
exit 1
