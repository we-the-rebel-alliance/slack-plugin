#!/usr/bin/env bash
# The repository's brand guard: no standalone product names another product's brand (principles#169, decision 0045).
#
# The names are assembled from fragments, so this file carries none of them and needs no exemption. Code, docs, skills,
# tests, scripts, workflows and the changelog are read, including paths. Built output is skipped: `dist/` is generated
# from the pinned contract, and the organisation's own brand guard excludes it too.
set -Eeuo pipefail

repo_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
first="jel"
second="ly"
third="to"
fourth="qan"
fifth="ru"
sixth="ne"
banned="(^|[^[:alnum:]])(${first}${second}|${third}${fourth}|${fifth}${sixth}s?)([^[:alnum:]]|$)"

mapfile -d '' paths < <(git -C "$repo_root" ls-files -z --cached --others --exclude-standard)

failed=0
for path in "${paths[@]}"; do
  case "$path" in
    dist/*|node_modules/*|package-lock.json|site/*|.cache/*) continue ;;
  esac
  if printf '%s' "$path" | grep -qiE -- "$banned"; then
    printf '%s: the path names a product\n' "$path" >&2
    failed=1
  fi
  if matches="$(grep -a -I -n -i -E -- "$banned" "$repo_root/$path" 2>/dev/null || true)"; then
    if [ -n "$matches" ]; then
      printf '%s\n' "$matches" | sed "s#^#$path:#" >&2
      failed=1
    fi
  fi
done

if [ "$failed" -ne 0 ]; then
  echo "brand: a product name appears in the repository" >&2
  exit 1
fi
echo "brand: clean"
