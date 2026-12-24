# CODE-09: the Code app as a filtered view of chats (2026-12-24)

Type: design record, never published. Status: approved with architect conditions C28 to C39. Design before code; dev hub only first; `coding.read_from_parts` stays OFF everywhere.

The Code list becomes the chat list filtered to chats that hold a coding workspace: same sessions, same rows, no new table, no second store. Today's behavior stays the default; one new value of an existing key turns the view on. Rollback is a setting change.

Sources: `code-one-store-step6-2026-12-24.md`, `code-redirect-step7-2026-12-24.md`, the CODE-08 conditions C1 to C27, `docs/design/RULES.md` rules 1 (fourth amendment), 9 and 12.

## 1. What a person sees

Today with the default `redirect`: Code is not in the rail, phone bar or All apps; old Code addresses land in chat on the Code filter, which shows the same sessions in chat's row style. The Code list screen (search, Needs you, day groups, archived toggle) is reachable only with the key `off`.

With `filtered_view`: Code is in the rail and All apps. `/apps/code` shows the Code list as people know it, with rows read from the chat list's Code filter. A row opens the session as a chat with the Changes, Terminal and Notes tabs. A teen, child or demoted owner gets an empty list, no count and no "New session" button. Visible change from the default: Code is back in the rail. From `off`: rows open in chat, not the Code screen.

## 2. The key and every address (C32)

One key, `coding.legacy_redirect`, four values (name kept: it is stored data; label, help and option copy change in all four locales). The normalizer stays fail-closed to `redirect`; stored `true` reads `redirect`, `false` reads `off`. The frontend hook's boolean becomes a rail-hidden predicate, not a mode proxy. New copy goes through `i18n:settings` and `scripts/settings-ahead-of-spec.json`.

| Address | redirect (default) | moved_page | filtered_view | off |
|---|---|---|---|---|
| Rail row, All apps | hidden | hidden | shown | shown |
| `/apps/code` | `/chat?kind=workspace` | moved page | Code list screen | old Code screen |
| `/apps/code/<id>` | that chat | moved page | that chat | old session screen |
| `?conversation=` | old screen | moved page | that chat (no old screen) | old screen |
| `/notes`, `?tab=terminal` | that chat's tab | moved page | that chat's tab | old screen tab |
| Notification link | as `/apps/code` or `/<id>` | moved page | as `/apps/code` or `/<id>` | old screen |

Every redirect uses replace, so Back never loops. A refusal is the same 404 body as an unknown id.

## 3. The list

**Query.** The existing `GET /api/conversations?kind=workspace&limit=30` with its cursor and `q`. No new route. New frontend call sites are classified reviewed-fast.

**Row fields (C31).** Additive fields on workspace rows only, taken from the one `coding_sessions` row the workspace branch already reads (the second state select is removed; no per-row session lookup; no value copied into a conversation column). Chat rows and the plain-array legacy path stay byte-identical (tested). Status chip: `state`. Folder: `repo` (client shows it with `whereWords`). Model and tier: same row. Last activity: already the row's `updatedAt`. Pinned and archived: the conversation's columns.

**Needs you, cost (C28, C29).** The earlier idea of reusing the batch loader was wrong: that loader runs only with `read_from_parts` ON, and with it OFF `reviews_waiting` per row reads a whole transcript (up to 4 MiB a part). The list instead counts waiting review parts in ONE grouped statement over the page's session ids, and the total in one grouped statement over all non-archived ids, never loading a transcript. Tests: statement count equal at 3 and 30 sessions with `read_from_parts` OFF and ON; a per-row count fails. Measure on a dev copy with the largest real transcripts: first-page time at 30 and 200 sessions before and after, recorded here. Over 100 ms, the total comes from `state` plus a cached count.

**Needs you filter (C30).** Server-side: `needs_you=1` on `kind=workspace`, same gate, same cursor. The count and the filter agree at 31 or more sessions (tested).

**Search, sort, archived (C34, C35).** Pinned first, then session activity, as the Code filter orders today. Search is the one search builder; the folder match is added there and only inside the gated set; message matches return no snippet or preview of coding output (a teen searching a folder name gets nothing). The archived count comes through the same post-gate path, or `archived=only` is fetched when the toggle opens; never an ungated count.

**The gate (C33).** `workspaceReadableBy` stays the one predicate. `needs_you_total`, any archived count and `next_cursor` are computed after it and after the trash filter. For a teen, child, demoted owner and an admin on a child's data the body is exactly `{ items: [], next_cursor: null }` with no total key, byte-identical across the four, with equal statement counts (no timing or statement signal). Tests red first, red again with each fix reverted. "New session" is hidden whenever the gate fails; for an owner it uses the same session start and lands in chat.

## 4. End state (C37)

CODE-09 is a bridge. At CODE-08 step 9 the Code rail row and the `/apps/code` screen go, and the chat Code filter is the one surface. Step 9 removes `SessionList`, `SessionView` and the list adapter; until then there is one adapter from conversation row to the old row shape, the old sort and day-group code is reused as is (no copy), and Kit Elements ship as they are (rule 9).

## 5. What is not done (C39)

No deletion of the Code screens or API (C16); no data move; `coding_messages` stays the write and approval store (C15); `read_from_parts` OFF; default unchanged. The owner turns the key on, and who, when and the counters go to `data-scratch/runs/` (C17).

## 6. Proof before the key can be `filtered_view` anywhere

1. Tests red first, red again per reverted fix: key values and the table above, rail visibility, gate bytes for the four refused cases, new fields, folder search, server filter and total, statement counts.
2. Rollback test (C38): flip `filtered_view` to `redirect` and to `off` mid-session; no stale rail, no loop, Back works.
3. Parity on a dev copy (C36): row count and order equal between `off` and `filtered_view`, including sessions with no conversation row and trashed ones; any difference listed by count, not title.
4. Dev-hub screenshots at 1211 and 375 px, opened by the session: owner with every state, empty, teen, search, a deep link, Back and Forward. Saved under `data-scratch/reports/shell-redesign/`.
5. Independent read-only review, and full `check.sh` or a named override with a medium code review (child and teen gate files).

## 7. Risks, with the answer

- Search is wider than the old list (message text matches). Answer: accept; it is the chat search people use.
- The list pages at 30; the old one loaded all. Answer: page; counts come from the server.
- Rail row long term. Answer: it stays only while this view is the bridge (section 4).
