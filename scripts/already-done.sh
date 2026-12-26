#!/usr/bin/env bash
# Intent: find matching work that is already open, landed, on the backlog, or promised.
# Usage: bash scripts/already-done.sh <words or paths>
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1

paths=()
words=()
for arg in "$@"; do
  candidate=${arg#./}
  is_path=0
  [[ -e "$candidate" ]] && is_path=1
  if (( ! is_path )); then
    while IFS= read -r wt_line; do
      case "$wt_line" in
        'worktree '*) [[ -e "${wt_line#worktree }/$candidate" ]] && is_path=1 ;;
      esac
    done < <(git worktree list --porcelain 2>/dev/null || true)
  fi
  if (( is_path )); then paths+=("$candidate"); else words+=("$arg"); fi
done

work_hits=()
worktrees=$(git worktree list --porcelain 2>/dev/null || true)
wt_branches=()
wt_paths=()
wt_dir=
while IFS= read -r line; do
  case "$line" in
    'worktree '*) wt_dir=${line#worktree } ;;
    'branch refs/heads/wt/'*)
      branch=${line#branch refs/heads/}
      wt_branches+=("$branch")
      wt_paths+=("$wt_dir")
      ;;
  esac
done <<< "$worktrees"

# Committed changes for all unmerged wt branches in one path-limited Git walk.
if ((${#paths[@]})); then
  unmerged_refs=$(git for-each-ref --no-merged origin/main --format='%(refname)' refs/heads/wt/ 2>/dev/null || true)
  if [[ -n "$unmerged_refs" ]]; then
    while IFS= read -r line; do
      [[ -n "$line" ]] || continue
      branch=${line%% *}
      path=${line#* }
      branch=${branch#refs/heads/}
      wt_dir=
      for ((i=0; i<${#wt_branches[@]}; i++)); do
        if [[ "${wt_branches[$i]}" == "$branch" ]]; then wt_dir=${wt_paths[$i]}; break; fi
      done
      if [[ -n "$wt_dir" ]]; then work_hits+=("$branch ($wt_dir): $path"); else work_hits+=("$branch: $path"); fi
    done < <(while IFS= read -r ref; do
      [[ -n "$ref" ]] || continue
      git diff --name-only "origin/main...$ref" -- "${paths[@]}" 2>/dev/null | sed "s|^|$ref |"
    done <<< "$unmerged_refs" | sort -u)
  fi

  # Only inspect the worktree's own uncommitted paths; status is path limited.
  for ((i=0; i<${#wt_branches[@]}; i++)); do
    branch=${wt_branches[$i]}
    grep -Fxq "refs/heads/$branch" <<< "$unmerged_refs" || continue
    wt_dir=${wt_paths[$i]}
    while IFS= read -r changed_path; do
      [[ -n "$changed_path" ]] || continue
      for path in "${paths[@]}"; do
        if [[ "$changed_path" == "$path" ]]; then
          hit="$branch ($wt_dir): $path"
          if [[ ! " ${work_hits[*]} " == *" $hit "* ]]; then work_hits+=("$hit"); fi
        fi
      done
    done < <(git -C "$wt_dir" status --porcelain --untracked-files=all -- "${paths[@]}" 2>/dev/null | sed -E 's/^...//')
  done
fi

landed_hits=()
for path in ${paths[@]+"${paths[@]}"}; do
  while IFS= read -r hit; do [[ -n "$hit" ]] && landed_hits+=("$hit"); done < <(git log origin/main -10 --oneline -- "$path" 2>/dev/null || true)
done
for word in ${words[@]+"${words[@]}"}; do
  while IFS= read -r hit; do [[ -n "$hit" ]] && landed_hits+=("$hit"); done < <(git log origin/main -10 --oneline -i --grep="$word" 2>/dev/null || true)
done

backlog_hits=()
if [[ -f docs/BACKLOG.md ]]; then
  for word in ${words[@]+"${words[@]}"}; do
    while IFS= read -r hit; do [[ -n "$hit" ]] && backlog_hits+=("$hit"); done < <(grep -i -n -F -- "$word" docs/BACKLOG.md | head -10 || true)
  done
fi

promise_hits=()
promise="$HOME/.local/bin/promise"
if [[ -x "$promise" ]]; then
  listing=$("$promise" list 2>/dev/null || true)
  for word in ${words[@]+"${words[@]}"}; do
    while IFS= read -r hit; do [[ -n "$hit" ]] && promise_hits+=("$hit"); done < <(grep -i -F -- "$word" <<< "$listing" || true)
  done
fi

found=0
print_section() {
  local heading=$1
  shift
  (($#)) || return 0
  found=1
  printf '%s\n' "$heading"
  printf '%s\n' "$@"
}
print_section 'Open work' ${work_hits[@]+"${work_hits[@]}"}
print_section 'Landed' ${landed_hits[@]+"${landed_hits[@]}"}
print_section 'Backlog' ${backlog_hits[@]+"${backlog_hits[@]}"}
print_section 'Promises' ${promise_hits[@]+"${promise_hits[@]}"}
(( found )) || printf '%s\n' 'nothing found'
exit 0
