#!/usr/bin/env bash
set -euo pipefail
if [[ $# -ne 1 || ! -f "$1" ]]; then echo "usage: $0 <db-path>" >&2; exit 2; fi
sqlite3 -readonly "$1" <<'SQL'
WITH sessions AS (
  SELECT id FROM coding_sessions
), counts AS (
  SELECT s.id,
    (SELECT COUNT(*) FROM coding_messages m WHERE m.session_id = s.id AND m.role = 'user') AS user_turns,
    (SELECT COUNT(*) FROM coding_messages m WHERE m.session_id = s.id AND m.role = 'agent') AS agent_messages,
    (SELECT COUNT(*) FROM coding_messages m WHERE m.session_id = s.id AND m.role IN ('user','agent')) AS mapped_turns,
    (SELECT m.role FROM coding_messages m WHERE m.session_id = s.id AND m.role IN ('user','agent') ORDER BY m.seq LIMIT 1) AS first_role,
    (SELECT COUNT(*) FROM conversation_turns t WHERE t.id LIKE 'coding:%' AND t.id LIKE 'coding:' || s.id || ':%') AS imported_turns
  FROM sessions s
)
SELECT id || ': coding_messages user messages=' || user_turns || ', agent messages=' || agent_messages || '; mapped turns=' || (user_turns + CASE WHEN first_role = 'agent' THEN 1 ELSE 0 END) || '; conversation_turns=' || imported_turns FROM counts ORDER BY id;
SELECT 'MISMATCHES: ' || COUNT(*) FROM coding_sessions s WHERE
  ((SELECT COUNT(*) FROM coding_messages m WHERE m.session_id=s.id AND m.role='user') + CASE WHEN (SELECT m.role FROM coding_messages m WHERE m.session_id=s.id AND m.role IN ('user','agent') ORDER BY m.seq LIMIT 1)='agent' THEN 1 ELSE 0 END) !=
  (SELECT COUNT(*) FROM conversation_turns t WHERE t.id LIKE 'coding:' || s.id || ':%');
SQL
