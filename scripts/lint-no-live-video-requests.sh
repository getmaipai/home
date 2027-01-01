#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TARGETS=("$ROOT/backend/tests" "$ROOT/frontend/src" "$ROOT/scripts" "$@")
if rg -n -i '((fetch|connect)\s*\([^)]*(youtube\.com|youtu\.be|googlevideo\.com|invidious|piped\.video|yewtu\.be|sponsor\.ajay\.app|dearrow|returnyoutubedislike))|((^|[;&|[:space:]])(curl|yt-dlp)\b[^;]*(youtube\.com|youtu\.be|googlevideo\.com|invidious|piped\.video|yewtu\.be|sponsor\.ajay\.app|dearrow|returnyoutubedislike))' "${TARGETS[@]}" -g '!lint-no-live-video-requests.sh' -g '!**/youtube/noLiveRequests.test.ts' -g '!**/*parser*.test.*' -g '!**/fixtures/**'; then
  echo "Live video service call patterns are not allowed in tests or scripts." >&2
  exit 1
fi
