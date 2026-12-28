# Code sub-sessions

Dev tier, explanation. A Code session keeps one main worker and hands parts of its work to child sessions. A child is a real session whose row names its parent, with its own worktree, lane and state. At most four live children per session, one level deep, and an outside agent never starts another outside agent.

## The parent link

`coding_sessions.parent_session_id` and `parent_kind` (`delegate`, `helper` or `review`) hold the link; the wire carries it as `parent` (spec `CodingSession.parent`), plus `parent_session_id` and `agent_kind`. Migration 0304 copied the Phase 1 demo keys out of the ledger JSON into the columns. A demo row that still has only the ledger keys keeps reading from them. `model` and `effort` sit on the same row for outside workers.

## Starting a child

`POST /api/code/sessions/{id}/children` with `{worker, brief, title?, model?, effort?, kind?}` returns the child, its first turn id and its worktree. The worktree exists when the parent works in a registered project; otherwise `worktree` is null and `worktree_error` says why. A child always starts in mode `ask`. Its turn joins the lane its worker implies: the local queue, or the outside lane that `coding.max_external_sessions` caps. `GET .../children` lists them with state and tokens, and the session view carries the same list.

## Limits

| Rule | Where it is enforced | Refusal |
|---|---|---|
| At most `coding.max_children_per_session` live children (default 4) | `spawnChild` | 409 |
| A child cannot start children | `spawnChild` | 403 |
| An outside agent cannot start an outside agent | `spawnChild` | 403 |
| A minor never starts an outside child | `createCodingSession` | 403 |

## The local coder's own helper

The local coder (Pi, no MCP) has the code agent's `start_local_helper` tool. Home offers it only to a top-level hub session of an adult who is not a guest, never in plan mode. Home checks the cap, then asks on the same card as a command (this once, never "for the session"), then calls `spawnChild`. The helper starts in mode `ask`, carries the parent's outside-content mark, and Stop or delete of the parent ends it. Its answer stays in its own session.

## Home tool for outside agents

`homeToolsFor(worker)` returns `start_local_helper` for `codex` and `claude-code`, and nothing for `local` or `claude-api` (both run on Pi, which has no MCP; `local` uses the tool above, `claude-api` has none). `handleHomeMcpRequest(person, sessionId, request)` in `lib/codingHomeMcp.ts` is the one hook the ACP client calls for every MCP request that reaches the Home server (`initialize`, `tools/list`, `tools/call`), and `homeMcpOffered(worker)` says whether `session/new` should name the server. The ACP client does not call them yet; that wiring is the ACP track's. The tool only ever starts a local child.

## What the parent sees

- Helper events from a worker (`helper_start`, `helper_end`) become one row each in `coding_helpers`, not sessions. The retention class is `code_helper_summary`.
- `usage_with_children` is the session's own tokens plus its live children's. `usage` never changes.
- A child's held approval appears in the parent's `requests` with `child_session_id`, and the owner answers it through the parent. A child that needs the person makes the parent read `needs_you` (derived, never stored).

## Reuse check

Nothing prebuilt covers a session that owns child sessions, so this adds no new store or queue. A child is a `coding_sessions` row (one more nullable link on the existing table), its turn runs through the existing household queue and both lane caps, its worktree comes from the projects API, its asks use the existing approval bridge, and its tokens are the existing per-session usage. The only new table is `coding_helpers`, for a worker's own sub-agent summaries, because those are not sessions. The spec key `coding.max_children_per_session` was added to `@maipai/spec` first (spec-v0.1.617) and pinned here.
