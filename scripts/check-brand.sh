#!/usr/bin/env bash
# The repository's brand guard: no standalone product names another product's brand (principles#169, decision 0045).
#
#   scripts/check-brand.sh              check the tree
#   scripts/check-brand.sh --self-test  prove the check fails on a planted name, a compound name, a name behind a NUL
#                                       byte and a path that names one, and still passes an ordinary word, then remove
#                                       the plants
#
# The names are assembled from fragments, so this file carries none of them and needs no exemption: it passes the same
# check it runs. Code, docs, skills, tests, scripts, workflows and the changelog are read, including paths. Built output
# is skipped: `dist/` is generated from the pinned contract, and the organisation's own brand guard excludes it too.
#
# The two long names are matched anywhere, without a word edge: a compound identifier that carries one, as a deployment
# repository's name or an environment prefix does, names the product just as plainly as the bare word. The four-letter
# compact client's name is bounded by a non-alphanumeric edge, because ordinary English words end in those letters and
# must still pass.
set -Eeuo pipefail

repo_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
first="jel"
second="ly"
third="to"
fourth="qan"
fifth="ru"
sixth="ne"
banned="(${first}${second}|${third}${fourth}|(^|[^[:alnum:]])${fifth}${sixth}s?([^[:alnum:]]|$))"

# The generated directories and the lockfile carry no text this repository wrote.
skipped() {
  case "$1" in
    dist/*|node_modules/*|package-lock.json|site/*|.cache/*) return 0 ;;
    *) return 1 ;;
  esac
}

# Every tracked file and every file not yet added, as a NUL list.
files() {
  git -C "$repo_root" ls-files -z --cached --others --exclude-standard
}

# Prints every occurrence as `path:line:text` and the offending paths, and returns 1 when there is one. A file is read
# as bytes, so a NUL byte cannot hide a name: `tr` turns it into a space, which keeps the text either side apart.
scan() {
  local path file found=0
  while IFS= read -r -d '' path; do
    skipped "$path" && continue
    if printf '%s' "$path" | grep -q -i -E -- "$banned"; then
      printf '%s: the path names a product\n' "$path"
      found=1
    fi
    file="$repo_root/$path"
    [ -f "$file" ] || continue
    while IFS= read -r line; do
      [ -n "$line" ] || continue
      printf '%s:%s\n' "$path" "$line"
      found=1
    done < <(grep -a -n -i -E -- "$banned" "$file" 2>/dev/null | tr '\000' ' ' || true)
  done < <(files)
  return "$found"
}

plant=""
self_test() {
  local plant_relative out
  if out="$(scan)"; then
    :
  else
    printf 'check-brand: --self-test needs a clean tree; this tree already fails:\n%s\n' "$out" >&2
    return 1
  fi

  plant_relative=".check-brand-plant.$$"
  plant="$repo_root/$plant_relative"
  trap '[ -z "$plant" ] || rm -rf -- "$plant"' EXIT
  mkdir -p -- "$plant"

  # A bare name, and a compound one, both fail.
  printf 'notes: the %s colour\n' "${first}${second}" >"$plant/bare.txt"
  if out="$(scan)" 2>/dev/null; then
    printf 'check-brand: a planted name passed the check\n' >&2
    return 1
  fi
  case "$out" in
    *"$plant_relative/bare.txt"*) ;;
    *)
      printf 'check-brand: the plant did not fail the check:\n%s\n' "$out" >&2
      return 1
      ;;
  esac
  rm -f -- "$plant/bare.txt"

  printf 'notes: deploy with %s-deploy\n' "${first}${second}" >"$plant/compound.txt"
  if out="$(scan)" 2>/dev/null; then
    printf 'check-brand: a compound name passed the check\n' >&2
    return 1
  fi
  rm -f -- "$plant/compound.txt"

  # A name behind a NUL byte is still a name.
  printf 'a name behind a byte: %s\0 hidden\n' "${third}${fourth}" >"$plant/nul.txt"
  if out="$(scan)" 2>/dev/null; then
    printf 'check-brand: a name behind a NUL byte passed the check\n' >&2
    return 1
  fi
  case "$out" in
    *"$plant_relative/nul.txt"*) ;;
    *)
      printf 'check-brand: the NUL plant did not fail the check:\n%s\n' "$out" >&2
      return 1
      ;;
  esac
  rm -f -- "$plant/nul.txt"

  # A path names a product as plainly as a line does.
  mkdir -p -- "$plant/${fifth}${sixth}"
  printf 'nothing here names a product\n' >"$plant/${fifth}${sixth}/notes.md"
  if out="$(scan)" 2>/dev/null; then
    printf 'check-brand: a path naming a product passed the check\n' >&2
    return 1
  fi
  rm -rf -- "$plant/${fifth}${sixth}"

  # An ordinary English word that ends in the same letters still passes, so the check cannot be satisfied by banning a
  # word nobody meant.
  printf 'notes: prune the stale frames, then pruning is done\n' >"$plant/ordinary.txt"
  if ! scan >/dev/null 2>&1; then
    printf 'check-brand: an ordinary word failed the check\n' >&2
    return 1
  fi
  rm -f -- "$plant/ordinary.txt"

  rm -rf -- "$plant"
  plant=""
  printf 'brand: the self-test passed\n'
}

if [ "${1-}" = "--self-test" ]; then
  self_test
  exit 0
fi

if ! out="$(scan)"; then
  printf '%s\n' "$out" >&2
  echo "brand: a product name appears in the repository" >&2
  exit 1
fi
echo "brand: clean"
