#!/usr/bin/env bash
set -euo pipefail
if [[ $# -ne 1 || ! -f "$1" ]]; then echo "usage: $0 <db-path>" >&2; exit 2; fi
db_path=$1
sqlite3 -readonly "$db_path" <<'SQL'
SELECT 'sessions (live, deleted): ' || SUM(CASE WHEN deleted_at IS NULL THEN 1 ELSE 0 END) || ', ' || SUM(CASE WHEN deleted_at IS NOT NULL THEN 1 ELSE 0 END) FROM coding_sessions;
SELECT 'conversations with a workspace: ' || COUNT(*) FROM conversations WHERE coding_session_id IS NOT NULL;
SELECT 'sessions without a conversation: ' || COUNT(*) FROM coding_sessions s WHERE s.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM conversations c WHERE c.coding_session_id = s.id);
SQL
