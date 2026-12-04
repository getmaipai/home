#!/usr/bin/env bash
# Register entry 34: a waiter must wait on a pid or a done-file (scripts/wait-for.sh), never on a `pgrep -f` pattern, because the
# waiter's own command line contains the pattern and matches itself forever. Fails when a shell script in scripts/ or the arm tools
# loops on pgrep -f. Usage: bash scripts/lint-waiters.sh [dir ...]
set -u
cd "$(dirname "$0")/.."
dirs=("$@"); [ ${#dirs[@]} -eq 0 ] && dirs=(scripts data-scratch/local-model/hard8/_tools)
bad=$(grep -rnE '(while|until)[^#]*pgrep[[:space:]]+-f|pgrep[[:space:]]+-f[^#]*(while|until)' --include='*.sh' "${dirs[@]}" 2>/dev/null | grep -v 'lint-waiters.sh' || true)
[ -z "$bad" ] && { echo "lint-waiters: ok"; exit 0; }
echo "lint-waiters: wait with scripts/wait-for.sh --pid N or --file PATH, not a pgrep -f loop:"; echo "$bad"; exit 1
