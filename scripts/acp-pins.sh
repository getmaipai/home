#!/usr/bin/env bash
# Regenerates backend/src/lib/acpPins/bun.lock from package.json and rewrites pins.json (refresh), or checks they agree (check).
set -euo pipefail
dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/../backend/src/lib/acpPins" && pwd)"
case "${1:-check}" in
  refresh)
    tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
    cp "$dir/package.json" "$tmp/"
    (cd "$tmp" && BUN_INSTALL_CACHE_DIR="$tmp/cache" bun install --ignore-scripts >/dev/null)
    cp "$tmp/bun.lock" "$dir/bun.lock"
    sha="$(shasum -a 256 "$dir/bun.lock" | cut -d' ' -f1)"
    node -e 'const f=process.argv[1],p=JSON.parse(require("fs").readFileSync(f,"utf8"));p.lockSha256=process.argv[2];require("fs").writeFileSync(f,JSON.stringify(p,null,2)+"\n")' "$dir/pins.json" "$sha"
    echo "acp-pins: refreshed, lock sha256 $sha" ;;
  check)
    want="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).lockSha256)' "$dir/pins.json")"
    have="$(shasum -a 256 "$dir/bun.lock" | cut -d' ' -f1)"
    [[ "$want" == "$have" ]] || { echo "acp-pins: bun.lock does not match pins.json; run: bash scripts/acp-pins.sh refresh" >&2; exit 1; } ;;
  *) echo "usage: acp-pins.sh refresh|check" >&2; exit 2 ;;
esac
