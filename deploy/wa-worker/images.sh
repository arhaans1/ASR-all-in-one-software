#!/usr/bin/env bash
# Shared by update.sh and setup.sh (on the server) and .github/workflows/wa-worker-images.yml (which builds the images):
# what goes into each image, and whether an image already holds a commit's code. Only defines functions: source it.

# The repository paths that end up in an image. An image is rebuilt only when one of these changed, so a change to the
# social publisher or the shared code doesn't restart WhatsApp. Keep them in step with the two Dockerfiles, and with the
# workflow's "paths" (which must cover all of these).
image_paths() {
  case "$1" in
    worker) printf '%s\n' apps/wa-worker ':(exclude)apps/wa-worker/README.md' ':(exclude)apps/wa-worker/.gitignore' \
      ':(exclude)apps/wa-worker/testdata' ':(exclude,glob)apps/wa-worker/**/*_test.go' ;;
    social) printf '%s\n' apps/worker/Dockerfile apps/worker/Dockerfile.dockerignore apps/worker/package.json apps/worker/src \
      packages/core/package.json packages/core/src packages/db/package.json packages/db/src \
      package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json patches ;;
    *) echo "Unknown image: $1" >&2; return 2 ;;
  esac
}

# image_has REPO_DIR IMAGE REVISION COMMIT: true when an image built from REVISION holds everything COMMIT has for it:
# it was built from COMMIT or a later commit, or nothing that goes into it differs between the two.
image_has() {
  local dir=$1 name=$2 rev=$3 commit=$4 paths
  [[ "$rev" =~ ^[0-9a-f]{40}$ ]] || return 1
  # An image that hasn't changed for long can be older than a shallow clone.
  git -C "$dir" cat-file -e "$rev^{commit}" 2>/dev/null ||
    git -C "$dir" fetch -q --depth=1 origin "$rev" 2>/dev/null || return 1
  git -C "$dir" merge-base --is-ancestor "$commit" "$rev" 2>/dev/null && return 0
  mapfile -t paths < <(image_paths "$name")
  git -C "$dir" diff --quiet "$rev" "$commit" -- "${paths[@]}"
}

# pull_images REPO_DIR: pulls the worker's and the social publisher's images (run it in deploy/wa-worker). Returns 75
# when GitHub hasn't finished building the checked-out code yet: starting then would run the previous version.
# An image named in .env (WA_WORKER_IMAGE, SOCIAL_WORKER_IMAGE) is taken as it is.
pull_images() {
  local dir=$1 head name image rev waiting=0
  if ! docker compose pull -q worker social </dev/null; then
    echo "Couldn't pull the images. If it says denied or unauthorized, log this server in to ghcr.io once" >&2
    echo "(deploy/wa-worker/README.md, \"Access to the images\")." >&2
    return 1
  fi
  head=$(git -C "$dir" rev-parse HEAD)
  for name in worker social; do
    image=$(docker compose config --images "$name")
    case "$image" in
      ghcr.io/arhaans1/asr-wa-worker:latest | ghcr.io/arhaans1/asr-social-worker:latest) ;;
      *) echo "$name: using $image (set in .env)."; continue ;;
    esac
    rev=$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image")
    if ! image_has "$dir" "$name" "$rev" "$head"; then
      echo "$name: the newest image is from ${rev:0:8}; GitHub hasn't built ${head:0:8} yet." >&2
      waiting=1
    fi
  done
  [ "$waiting" = 0 ] || return 75
}
