#!/usr/bin/env bash
# Build the wplace-archive image with docker or podman and tag it
# ghcr.io/mia-cx/wplace-archive:<short git sha>, or <short git sha>-dirty when this workspace has
# uncommitted changes. Pushes the tag only with --push, which needs a clean tree, so a pushed
# tag always names the commit it was built from.
#
#   scripts/build-image.sh [--push]
set -euo pipefail

push=false
case ${1:-} in
  --push) push=true ;;
  '') ;;
  *) echo "usage: $0 [--push]" >&2; exit 2 ;;
esac

cd "$(dirname "$0")/.."
engine=$(command -v docker || command -v podman) || {
  echo "build-image.sh needs docker or podman" >&2
  exit 1
}

tag=$(git rev-parse --short HEAD)
if [[ -n $(git status --porcelain -- .) ]]; then
  if $push; then
    echo "commit first: a pushed tag must name the commit it was built from" >&2
    exit 1
  fi
  tag=$tag-dirty
fi
image=ghcr.io/mia-cx/wplace-archive:$tag

"$engine" build --tag "$image" .
if $push; then
  "$engine" push "$image"
fi
echo "$image"
