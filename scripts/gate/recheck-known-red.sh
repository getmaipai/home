#!/usr/bin/env bash
# Intent: re-run each known-red backend/src test alone (bounded, one at a time) and name the ones that pass now, so they can leave scripts/gate/known-red-src.json.
set -u
cd "$(dirname "$0")/../../backend"
for f in $(bun -e 'for (const e of require("../scripts/gate/known-red-src.json").files) console.log(e.file)'); do
  if MAIPAI_TEST_NO_PORTS=1 perl -e 'alarm 120; exec @ARGV' bun test --timeout 20000 "./$f" >/dev/null 2>&1; then echo "REMOVE FROM LIST (passes now): $f"; else echo "still red: $f"; fi
done
