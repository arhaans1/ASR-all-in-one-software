#!/usr/bin/env bash
# Vercel's "Ignored Build Step" (vercel.json "ignoreCommand"): exit 0 skips the build, exit 1 builds.
# Build minutes are paid, so a deploy is built only when someone needs what it produces:
#   - Production (main): skipped when every file changed since the last production deploy is docs, tests,
#     migrations, the e2e app, the WhatsApp worker, CI config or other files the web app never reads; and skipped
#     when main has already moved past this commit, because the newer commit's deploy builds these changes too
#     (several merges in a row then cost one build, not one each).
#   - Previews: only for preview/* branches. Vercel makes no deployment for other branches at all
#     (vercel.json "git.deploymentEnabled"). The "preview" label on a pull request pushes its head to
#     preview/pr-<number> (.github/workflows/preview-branch.yml). Bots' commits and branches that differ from main
#     only in non-app files are skipped there too.
# Anything unclear (no previous deploy, a commit not in the clone, main unreadable) builds.
set -u
# Vercel runs this from the project's root directory, not the repository's: compare the whole repository.
cd "$(git rev-parse --show-toplevel)" || exit 1

# Paths the production build and the running app never read. Keep this list narrow: when in doubt, build.
# (packages/core/kb/*.md are help articles compiled into the app, so Markdown in general is NOT skipped.
# Migrations are applied to the database separately; the web build never reads them.)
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
  ':(exclude)packages/db/migrations/**'
  ':(exclude,glob)**/test/**'
  ':(exclude,glob)**/*.test.ts'
  ':(exclude,glob)**/*.test.tsx'
  ':(exclude).env.example'
)

head="${VERCEL_GIT_COMMIT_SHA:-HEAD}"
ref="${VERCEL_GIT_COMMIT_REF:-}"

# Prints main's newest commit (fetched into origin/main), or nothing when it can't be read.
main_tip() {
  git fetch --quiet --depth=200 origin +refs/heads/main:refs/remotes/origin/main 2>/dev/null || return 0
  git rev-parse --verify --quiet refs/remotes/origin/main
}

if [ "${VERCEL_ENV:-}" != "production" ]; then
  case "$ref" in
    preview/*) ;;
    *) echo "Skipping: previews are built only for preview/* branches (add the 'preview' label to the pull request)."; exit 0 ;;
  esac
  case "${VERCEL_GIT_COMMIT_AUTHOR_LOGIN:-}" in
    *"[bot]") echo "Skipping: a bot's commit (${VERCEL_GIT_COMMIT_AUTHOR_LOGIN})."; exit 0 ;;
  esac
  tip=$(main_tip)
  base=""
  [ -n "$tip" ] && base=$(git merge-base "$tip" "$head" 2>/dev/null || true)
  if [ -n "$base" ] && [ -z "$(git diff --name-only "$base" "$head" -- . "${skip[@]}")" ]; then
    echo "Skipping preview: this branch changes only docs, tests, migrations or other non-app files."
    exit 0
  fi
  echo "Building preview of $ref."
  exit 1
fi

prev="${VERCEL_GIT_PREVIOUS_SHA:-}"
if [ -z "$prev" ]; then echo "Building: no previous production deploy to compare with."; exit 1; fi
if [ "$prev" = "$head" ]; then echo "Building: a redeploy of the same commit."; exit 1; fi

tip=$(main_tip)
if [ -z "$tip" ]; then
  echo "Note: couldn't read main's newest commit; not checking whether a newer deploy covers this one."
elif [ "$tip" != "$(git rev-parse "$head" 2>/dev/null)" ] && git merge-base --is-ancestor "$head" "$tip" 2>/dev/null; then
  echo "Skipping: main has moved on to ${tip:0:7}; that deploy builds this commit's changes too."
  exit 0
fi

if ! git cat-file -e "${prev}^{commit}" 2>/dev/null; then
  git fetch --quiet --depth=100 origin "$prev" 2>/dev/null || true
fi
if ! git cat-file -e "${prev}^{commit}" 2>/dev/null; then
  echo "Building: the last deployed commit ${prev:0:7} isn't in this clone."
  exit 1
fi

changed=$(git diff --name-only "$prev" "$head" -- . "${skip[@]}")
if [ -z "$changed" ]; then
  echo "Skipping: only docs, tests or other non-app files changed since ${prev:0:7}:"
  git diff --name-only "$prev" "$head" | head -20
  exit 0
fi
echo "Building: app files changed since ${prev:0:7}, e.g.:"
echo "$changed" | head -10
exit 1
