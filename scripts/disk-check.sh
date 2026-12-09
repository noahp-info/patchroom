#!/usr/bin/env bash
# Disk guard for parallel worktree builds. Reports free space and build folder size.
# Never deletes anything: it only prints what is safe to remove.
#
# Usage: bash scripts/disk-check.sh [--quiet]
#   --quiet   print only on warn or stop
# Exit codes: 0 ok, 1 warn, 2 stop.
# Env (integers, GB):
#   PATCHROOM_DISK_MIN_FREE_GB  default 30. Free space under it warns. Under half of it stops.
#   PATCHROOM_BUILD_MAX_GB      default 25. Total target/ + node_modules/ across worktrees warns.
#   PATCHROOM_IDLE_MIN          default 120. A target/ untouched this many minutes is idle.
#   PATCHROOM_DISK_FAKE_FREE_KB test hook: replaces the measured free space.
set -uo pipefail

quiet=0
[ "${1:-}" = "--quiet" ] && quiet=1

min_free_gb="${PATCHROOM_DISK_MIN_FREE_GB:-30}"
max_build_gb="${PATCHROOM_BUILD_MAX_GB:-25}"
idle_min="${PATCHROOM_IDLE_MIN:-120}"

root="$(git rev-parse --show-toplevel 2>/dev/null)" || { echo "disk-check: not in a git repo" >&2; exit 0; }

free_kb="${PATCHROOM_DISK_FAKE_FREE_KB:-$(df -Pk "$root" | awk 'NR==2{print $4}')}"
min_kb=$((min_free_gb * 1048576))
max_kb=$((max_build_gb * 1048576))

gb() { awk -v k="$1" 'BEGIN{printf "%.1f", k/1048576}'; }

# One entry per worktree: path|branch (empty when detached)
wts="$(git worktree list --porcelain | awk '
  /^worktree /{ if (p!="") print p "|" b; p=substr($0,10); b="" }
  /^branch /{ b=$2; sub("refs/heads/","",b) }
  END{ if (p!="") print p "|" b }')"

total_kb=0
rows=""   # size_kb<TAB>path|branch<TAB>target_kb
while IFS='|' read -r path branch; do
  [ -z "$path" ] && continue
  t=0; n=0
  [ -d "$path/target" ] && t="$(du -sk "$path/target" 2>/dev/null | awk '{print $1}')"
  for nm in "$path/node_modules" "$path/ui/node_modules"; do
    [ -d "$nm" ] && n=$((n + $(du -sk "$nm" 2>/dev/null | awk '{print $1}')))
  done
  s=$((t + n))
  total_kb=$((total_kb + s))
  rows="${rows}${s}|${path}|${branch}|${t}"$'\n'
done <<<"$wts"

status=0
reason=""
if [ "$free_kb" -lt $((min_kb / 2)) ]; then
  status=2; reason="STOP: only $(gb "$free_kb") GB free (stop under $(gb $((min_kb / 2))) GB)."
elif [ "$free_kb" -lt "$min_kb" ]; then
  status=1; reason="WARN: only $(gb "$free_kb") GB free (warn under ${min_free_gb} GB)."
fi
if [ "$total_kb" -gt "$max_kb" ]; then
  [ "$status" -eq 0 ] && status=1
  reason="${reason:+$reason }WARN: build folders total $(gb "$total_kb") GB (warn over ${max_build_gb} GB)."
fi

if [ "$status" -eq 0 ] && [ "$quiet" -eq 1 ]; then exit 0; fi

echo "disk-check: free $(gb "$free_kb") GB on the repo volume; target/ + node_modules/ total $(gb "$total_kb") GB across $(grep -c . <<<"$wts") worktrees"
echo "Biggest worktrees:"
sort -rn <<<"$rows" | grep . | head -5 | while IFS='|' read -r s p b t; do
  printf '  %6s GB  %s  (%s)\n' "$(gb "$s")" "$p" "${b:-detached}"
done

if [ "$status" -eq 0 ]; then echo "OK"; exit 0; fi
echo "$reason"

# Merged and clean worktrees are safe to remove. One batched gh call, plus git as fallback.
merged_heads=""
if command -v gh >/dev/null 2>&1; then
  merged_heads="$(gh pr list --state merged --limit 200 --json headRefName --jq '.[].headRefName' 2>/dev/null || true)"
fi
git_merged="$(git branch --merged origin/dev --format='%(refname:short)' 2>/dev/null || true)"

main_wt="$(head -1 <<<"$wts" | cut -d"|" -f1)"
echo "Merged and clean worktrees (safe to remove, nothing is deleted by this script):"
found=0
while IFS='|' read -r s p b t; do
  [ -z "$p" ] && continue
  [ "$p" = "$main_wt" ] && continue
  [ "$p" = "$root" ] && continue
  [ -z "$b" ] && continue
  case "$b" in dev|main) continue ;; esac
  grep -qxF "$b" <<<"$merged_heads"$'\n'"$git_merged" || continue
  [ -z "$(git -C "$p" status --porcelain 2>/dev/null)" ] || continue
  found=1
  echo "  git worktree remove \"$p\"   # $(gb "$s") GB, branch $b"
done <<<"$rows"
[ "$found" -eq 0 ] && echo "  none"

echo "Idle worktrees (target/ untouched for ${idle_min}+ min), reclaim the build folder only:"
found=0
while IFS='|' read -r s p b t; do
  [ -z "$p" ] && continue
  [ "${t:-0}" -gt 0 ] || continue
  [ "$p" = "$root" ] && continue
  recent="$(find "$p/target" "$p/target/debug" "$p/target/debug/deps" -maxdepth 0 -mmin "-${idle_min}" 2>/dev/null)"
  [ -z "$recent" ] || continue
  found=1
  echo "  cargo clean --manifest-path \"$p/Cargo.toml\"   # $(gb "$t") GB"
done <<<"$rows"
[ "$found" -eq 0 ] && echo "  none"
exit "$status"
