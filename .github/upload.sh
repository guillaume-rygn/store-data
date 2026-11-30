#!/usr/bin/env bash
# upload.sh DAY FILE... : attach files to release data-DAY, creating it if needed.
# Parallel jobs race to create the same release, so creation failures are retried as uploads.
set -euo pipefail
day=$1; shift
[ $# -gt 0 ] || { echo "nothing to upload"; exit 0; }
tag="data-$day"
for i in 1 2 3 4 5; do
  gh release view "$tag" >/dev/null 2>&1 || gh release create "$tag" --title "data $day" --notes "" --latest=false >/dev/null 2>&1 || true
  if gh release upload "$tag" "$@" --clobber; then exit 0; fi
  sleep $((i * 10))
done
exit 1
