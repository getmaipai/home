#!/usr/bin/env bash
# OPS-04: write the plain-words release note for a tag into the live install's docs/releases/, where the Updates page reads it.
# Usage: scripts/ship-notes.sh <from-tag> <to-tag> <out-dir>
# Fail-open by design: a missing, slow or broken notes step prints one warning and still exits 0, so it can never block or roll back a ship.
# MAIPAI_SHIP_NOTES_CMD overrides the notes command (tests).
from="${1:-}"; to="${2:-}"; out="${3:-}"
cmd="${MAIPAI_SHIP_NOTES_CMD:-$(dirname "$0")/release-notes.sh}"
if [[ -z "$from" || -z "$to" || -z "$out" ]]; then echo "ship notes: warning, usage is ship-notes.sh <from-tag> <to-tag> <out-dir>; no note written" >&2; exit 0; fi
err_f="$(mktemp)"; trap 'rm -f -- "$err_f"' EXIT
if ! ( perl -e 'alarm 20; exec { $ARGV[0] } @ARGV or exit 127' "$cmd" "$from" "$to" --out-dir "$out" >/dev/null 2>"$err_f" ); then
  why="$(grep -v '^[[:space:]]*$' "$err_f" 2>/dev/null | tail -n 1)"
  echo "ship notes: warning, the release note for $to was not written${why:+ (last error: $why)} (the ship is not affected; run scripts/release-notes.sh $from $to later)" >&2
fi
exit 0
