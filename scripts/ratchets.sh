#!/usr/bin/env bash
# Intent: enforce committed upper bounds for Home source and dependency counts.
set -euo pipefail
cd "$(dirname "$0")/.."
exec bun scripts/ratchets.ts "$@"
