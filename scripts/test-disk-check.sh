#!/usr/bin/env bash
# Proves scripts/disk-check.sh exits 0 / 1 / 2 on the right thresholds, stays silent with
# --quiet when ok, lists merged and clean worktrees, and never deletes anything.
# Builds a throwaway git repo with fake target/ folders, so it needs no cargo build.
set -euo pipefail

# A git hook exports GIT_DIR and friends. Drop them so the throwaway repo stays separate.
unset $(git rev-parse --local-env-vars)
export GIT_CONFIG_NOSYSTEM=1

here=$(cd "$(dirname "$0")" && pwd)
check="$here/disk-check.sh"
tmp=$(cd "$(mktemp -d)" && pwd -P)
trap 'rm -rf "$tmp"' EXIT
fail=0

# Keep gh out of the test: the script falls back to git branch --merged.
mkdir "$tmp/bin"
printf '#!/bin/sh\nexit 1\n' >"$tmp/bin/gh"
chmod +x "$tmp/bin/gh"
export PATH="$tmp/bin:$PATH"

g() { git -c user.name=T -c user.email=1+t@users.noreply.github.com "$@"; }

repo="$tmp/main"
mkdir -p "$repo"
g -C "$repo" init -q -b dev
echo a >"$repo/f"
printf 'target/\nnode_modules/\n' >"$repo/.gitignore"
g -C "$repo" add f .gitignore
g -C "$repo" commit -q -m init
# A bare origin lets origin/dev exist for git branch --merged.
g clone -q --bare "$repo" "$tmp/origin.git"
g -C "$repo" remote add origin "$tmp/origin.git"
g -C "$repo" fetch -q origin

# Worktree "done": branch merged into origin/dev and clean. Worktree "busy": unmerged work.
g -C "$repo" worktree add -q "$tmp/wt-done" -b feat/done origin/dev
g -C "$repo" worktree add -q "$tmp/wt-busy" -b feat/busy origin/dev
echo x >"$tmp/wt-busy/f"
g -C "$tmp/wt-busy" commit -q -am work

# Fake build folders: 4 MB in done, 2 MB in busy. Backdate done so it counts as idle.
for w in wt-done wt-busy; do
  mkdir -p "$tmp/$w/target/debug/deps"
done
dd if=/dev/zero of="$tmp/wt-done/target/debug/deps/blob" bs=1024 count=4096 2>/dev/null
dd if=/dev/zero of="$tmp/wt-busy/target/debug/deps/blob" bs=1024 count=2048 2>/dev/null
touch -t 202001010000 "$tmp/wt-done/target" "$tmp/wt-done/target/debug" "$tmp/wt-done/target/debug/deps"

cd "$repo"

# run <name> <expected exit> <expected output substring or -> [--quiet]; env comes from the caller.
run() {
  name="$1" want="$2" sub="$3"
  shift 3
  set +e
  out=$(bash "$check" "$@" 2>&1)
  got=$?
  set -e
  if [ "$got" != "$want" ]; then
    echo "FAIL $name: exit $got, wanted $want"; echo "$out"; fail=1; return
  fi
  if [ "$sub" = "-" ]; then
    [ -z "$out" ] || { echo "FAIL $name: expected no output"; echo "$out"; fail=1; return; }
  elif ! grep -qF -- "$sub" <<<"$out"; then
    echo "FAIL $name: output lacks '$sub'"; echo "$out"; fail=1; return
  fi
  echo "ok   $name"
}

export PATCHROOM_DISK_FAKE_FREE_KB=$((100 * 1048576))
export PATCHROOM_IDLE_MIN=60

PATCHROOM_DISK_MIN_FREE_GB=30 PATCHROOM_BUILD_MAX_GB=25 run "ok" 0 "OK"
PATCHROOM_DISK_MIN_FREE_GB=30 PATCHROOM_BUILD_MAX_GB=25 run "ok quiet is silent" 0 "-" --quiet
PATCHROOM_DISK_MIN_FREE_GB=150 PATCHROOM_BUILD_MAX_GB=25 run "low free warns" 1 "WARN: only"
PATCHROOM_DISK_MIN_FREE_GB=150 PATCHROOM_BUILD_MAX_GB=25 run "warn quiet still prints" 1 "WARN: only" --quiet
PATCHROOM_DISK_MIN_FREE_GB=250 PATCHROOM_BUILD_MAX_GB=25 run "under half stops" 2 "STOP: only"
PATCHROOM_DISK_MIN_FREE_GB=30 PATCHROOM_BUILD_MAX_GB=0 run "build total warns" 1 "build folders total"
PATCHROOM_DISK_MIN_FREE_GB=250 PATCHROOM_BUILD_MAX_GB=25 run "lists merged and clean" 2 "git worktree remove \"$tmp/wt-done\""
PATCHROOM_DISK_MIN_FREE_GB=250 PATCHROOM_BUILD_MAX_GB=25 run "lists cargo clean for idle" 2 "cargo clean --manifest-path \"$tmp/wt-done/Cargo.toml\""

out=$(PATCHROOM_DISK_MIN_FREE_GB=250 bash "$check" 2>&1 || true)
if grep -qF "git worktree remove \"$tmp/wt-busy\"" <<<"$out"; then
  echo "FAIL unmerged worktree listed as removable"; fail=1
else
  echo "ok   unmerged worktree not listed"
fi

# Dirty merged worktree is not safe to remove.
echo dirty >"$tmp/wt-done/untracked"
out=$(PATCHROOM_DISK_MIN_FREE_GB=250 bash "$check" 2>&1 || true)
if grep -qF "git worktree remove \"$tmp/wt-done\"" <<<"$out"; then
  echo "FAIL dirty worktree listed as removable"; fail=1
else
  echo "ok   dirty worktree not listed"
fi

# Nothing was deleted.
if [ -f "$tmp/wt-done/target/debug/deps/blob" ] && [ -f "$tmp/wt-busy/target/debug/deps/blob" ]; then
  echo "ok   nothing deleted"
else
  echo "FAIL script deleted a build folder"; fail=1
fi

exit "$fail"
