#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
HOOKS="$ROOT/scripts/hooks"
# The scratch-weights guard also blocks when its root is over the size cap, so these canaries run against an empty throwaway root: the result must not depend on how much the real root holds (it was 168 GB on 2026-12-23 and turned main red).
SCRATCH_TMP="$(mktemp -d)"; trap 'rm -rf "${SCRATCH_TMP:?}"' EXIT
export MAIPAI_SCRATCH_WEIGHTS="$SCRATCH_TMP"
found=0
while IFS= read -r guard; do
  [[ -f "$guard" ]] || continue
  [[ "$(basename "$guard")" == "guard-canaries.test.sh" ]] && continue
  name="$(basename "$guard" .sh)"
  canaries="$HOOKS/canaries/$name"
  catches=("$canaries"/catch-*.txt)
  passes=("$canaries"/pass-*.txt)
  if [[ ! -f "${catches[0]}" || ! -f "${passes[0]}" ]]; then
    echo "no canaries for $name" >&2
    exit 1
  fi
  for file in "${catches[@]}"; do
    [[ -f "$file" ]] || continue
    found=1
    command="$(cat "$file")"
    input="$(jq -cn --arg command "$command" '{tool_input:{command:$command}}')"
    set +e
    printf '%s' "$input" | bash "$guard" >/dev/null 2>&1
    status=$?
    set -e
    if [[ $status -ne 2 ]]; then echo "$name: expected exit 2 for $(basename "$file"), got $status" >&2; exit 1; fi
  done
  for file in "${passes[@]}"; do
    [[ -f "$file" ]] || continue
    command="$(cat "$file")"
    input="$(jq -cn --arg command "$command" '{tool_input:{command:$command}}')"
    set +e
    printf '%s' "$input" | bash "$guard" >/dev/null 2>&1
    status=$?
    set -e
    if [[ $status -ne 0 ]]; then echo "$name: expected exit 0 for $(basename "$file"), got $status" >&2; exit 1; fi
  done
done < <(find "$HOOKS" -maxdepth 1 -type f \( -name '*-guard*.sh' -o -name 'guard-*.sh' \) | sort)
[[ $found -eq 1 ]] || { echo "no guards found" >&2; exit 1; }
echo "guard canaries: ok"
