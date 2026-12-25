#!/usr/bin/env bash
# Measures compressors made for DNA on the target of dna-chr21-1, for causes/dna/rivals.json.
#   bash causes/dna/rivals.sh [WORK_DIR]
# Linux with git, cmake, make, a C compiler and Node. It clones the tools at fixed commits, packs the
# target at every level, unpacks it again and compares. A line counts only with "restored": yes.
# The tools are GPL-3.0: nothing of them is copied into this repository.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
work=${1:-$(mktemp -d)}
mkdir -p "$work"
node "$here/rebuild.mjs" "$work/target.txt" || exit 1
limit=${LIMIT_SECONDS:-1200}

get() { # name, repository, commit
  git clone -q "$2" "$work/$1" || return 1
  if [ -n "$3" ]; then git -C "$work/$1" checkout -q "$3" || return 1; fi
  echo "$1 at $(git -C "$work/$1" rev-parse HEAD)"
}

measure() { # tool, level, packed file, restored file, seconds
  local ok=no
  if [ -f "$4" ] && cmp -s "$work/target.txt" "$4"; then ok=yes; fi
  echo "RESULT tool=$1 level=$2 bytes=$( [ -f "$3" ] && stat -c %s "$3" || echo none ) seconds=$5 restored=$ok"
}

if get geco3 https://github.com/cobilab/geco3 "${GECO3_COMMIT:-6d5c4f45ee7fe785de12414f19376519121d78ba}" && (cd "$work/geco3/src" && ls && { [ ! -f CMakeLists.txt ] || cmake . > /dev/null; } && make -s 2>&1 | tail -3) && [ -x "$work/geco3/src/GeCo3" ]; then
  bin="$work/geco3/src"
  "$bin/GeCo3" -s 2>&1 | head -60 || true
  for level in ${GECO3_LEVELS:-1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16}; do
    dir="$work/geco3-$level"; mkdir -p "$dir"; cp "$work/target.txt" "$dir/t.txt"
    start=$(date +%s)
    (cd "$dir" && timeout "$limit" "$bin/GeCo3" -l "$level" t.txt > pack.log 2>&1 && timeout "$limit" "$bin/GeDe3" t.txt.co > unpack.log 2>&1) || tail -3 "$dir/pack.log"
    measure geco3 "$level" "$dir/t.txt.co" "$dir/t.txt.de" $(( $(date +%s) - start ))
    rm -rf "$dir"
  done
else
  echo "geco3 could not be built"
fi

if get jarvis3 https://github.com/cobilab/jarvis3 "${JARVIS3_COMMIT:-519b431095a70219bfb4c474628bc7398f666fd0}" && (cd "$work/jarvis3/src" && make -s 2>&1 | tail -3); then
  bin="$work/jarvis3/src"
  "$bin/JARVIS3" -s 2>&1 | head -60 || true
  for level in ${JARVIS3_LEVELS:-20 21 22 23 25 26 27 28 29 30 31 32 33 34 35 36 37 38 39 40}; do
    dir="$work/jarvis3-$level"; mkdir -p "$dir"; cp "$work/target.txt" "$dir/t.txt"
    start=$(date +%s)
    (cd "$dir" && timeout "$limit" "$bin/JARVIS3" -l "$level" t.txt > pack.log 2>&1 && timeout "$limit" "$bin/JARVIS3" -d t.txt.jc > unpack.log 2>&1) || tail -3 "$dir/pack.log"
    measure jarvis3 "$level" "$dir/t.txt.jc" "$dir/t.txt.jc.jd" $(( $(date +%s) - start ))
    rm -rf "$dir"
  done
else
  echo "jarvis3 could not be built"
fi
