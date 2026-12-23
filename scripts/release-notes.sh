#!/usr/bin/env bash
# OPS-04: write docs/releases/<to-tag>.md, a short plain-words note (New, Better, Fixed) from the commits between two tags.
# Usage: scripts/release-notes.sh <from-tag> <to-tag>      e.g. scripts/release-notes.sh v0.2.98 v0.2.99
# Only reads git history and writes one markdown file. It never tags, pushes or ships.
set -euo pipefail
cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
exec bun scripts/releaseNotes.ts "$@"
