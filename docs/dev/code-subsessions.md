# Code sub-sessions

Dev tier, explanation. A Code session keeps one main worker and hands parts of its work to child sessions. A child is a real session whose row names its parent, with its own worktree, lane and state. At most four live children per session, one level deep. Any of the four agents may ask for an outside helper, and it starts only after the person presses its card: an agent alone never starts one.

## The parent link

`coding_sessions.parent_session_id` and `parent_kind` (`delegate`, `helper` or `review`) hold the link; the wire carries it as `parent` (spec `CodingSession.parent`), plus `parent_session_id` and `agent_kind`. Migration 0304 copied the Phase 1 demo keys out of the ledger JSON into the columns. A demo row that still has only the ledger keys keeps reading from them. `model` and `effort` sit on the same row for outside workers.

## Starting a child

`POST /api/code/sessions/{id}/children` with `{worker, brief, title?, model?, effort?, kind?}` returns the child, its first turn id and its worktree. The worktree exists when the parent works in a registered project; otherwise `worktree` is null and `worktree_error` says why. A child always starts in mode `ask`. Its turn joins the lane its worker implies: the local queue, or the outside lane that `coding.max_external_sessions` caps. `GET .../children` lists them with state and tokens, and the session view carries the same list.

## Limits

| Rule | Where it is enforced | Refusal |
|---|---|---|
| At most `coding.max_children_per_session` live children (default 4) | `spawnChild` | 409 |
| A child cannot start children | `spawnChild` | 403 |
| The parent's agent starts an outside helper only after its card | `spawnChild` (`approvedOutside`) | 403 |
| A local helper starts only while the local coder is ready | `spawnChild` | 403 |
| A minor never starts an outside child | `createCodingSession` | 403 |

## The `start_helper` tool

The parent's model writes the brief: the goal, the files or area, what done looks like, and what not to touch. `worker` is `local` (the default), `codex`, `claude-code` or `claude-api`; `title`, `model` and `effort` are optional.

| Parent | Where the tool comes from | Outside `worker` |
|---|---|---|
| Local coder, Claude API | Home's Pi extension (`lib/codingPiLaunch.ts`), offered to a top-level hub session of an adult who is not a guest, never in plan mode | A card |
| Claude Code, Codex | Home's MCP server (below) | A card |

A local helper from the Pi tool asks on the same card as a command (this once, never "for the session"). The helper starts in mode `ask`, carries the parent's outside-content mark, and Stop or delete of the parent ends it.

## The card for an outside helper

The card shows the helper, the model, the folder, whose account it uses and the whole brief. It appears in every mode, including Edits by itself and unattended; Plans only refuses. No level, allowance, "for this session" or spoken yes answers it; only a press does. Before any card, `outsideHelperRefusal` checks the adult gate, the admin's policy, the account and the brief: at most 8,000 characters, no hidden characters, nothing that looks like a password or key.

## Home tool for outside agents

`homeToolsFor(worker)` returns `start_helper` for `codex` and `claude-code`, and nothing for `local` or `claude-api` (both run on Pi, which has no MCP). A helper cannot start one of its own. `handleHomeMcpRequest(person, sessionId, request)` in `lib/codingHomeMcp.ts` is the one hook the ACP client calls for every MCP request that reaches the Home server (`initialize`, `tools/list`, `tools/call`), and `homeMcpOffered(worker)` says whether `session/new` should name the server. That hook starts only a local child. A call naming an outside `worker` goes to the turn host instead, which holds it for the card above; the turn ending takes the card with it, and nothing starts.

The program reaches the tool over one unix socket per turn (`lib/codingHomeToolSocket.ts`). Home makes the socket in `coding-sock/` under the data folder (folder 0700, socket 0600, a random name), accepts one connection, and removes it when the turn ends; leftovers are swept at start. `session/new` names a stdio tool server `home` whose command is the system's `/usr/bin/nc -U <socket>`, and the fence lists that one path in `allowUnixSockets`. Home opens no TCP port for it. The fence cannot filter sockets by path on Linux, so there the tool is not declared inside the fence.

Every `tools/call` is checked again: the person, the session, that the turn still runs, at most 3 calls per turn, and a brief of at most 8,000 characters. For a local helper, Home's own ask (`helper_start`, shown as "Start a local helper" plus the brief's first line) must be a yes: Plans only says no, Asks first shows a card with no "for this session", Edits by itself and above run it. When the program asked first, that yes covers the one call. An outside helper is answered only by its card: no level, program permission or earlier yes counts. A refusal is a tool result the agent can read. Only an outcome and a duration are logged.

## What the parent sees

- Helper events from a worker (`helper_start`, `helper_end`) become one row each in `coding_helpers`, not sessions. The retention class is `code_helper_summary`.
- A helper's first turn ends (done, failed or stopped): one `coding_helpers` row on the parent (`helper_id` `child:<id>`) with its answer, the last 1,500 characters, and its branch. The helper card shows it. The parent's next turn starts with it, quoted as data another agent reported. Home starts no parent turn for it, and a tainted child taints the parent. A hub restart during the first turn loses the report.
- `usage_with_children` is the session's own tokens plus its live children's. `usage` never changes.
- A child's held approval appears in the parent's `requests` with `child_session_id`, and the owner answers it through the parent. A child that needs the person makes the parent read `needs_you` (derived, never stored).

## Reuse check

Nothing prebuilt covers a session that owns child sessions, so this adds no new store or queue. A child is a `coding_sessions` row (one more nullable link on the existing table), its turn runs through the existing household queue and both lane caps, its worktree comes from the projects API, its asks use the existing approval bridge, and its tokens are the existing per-session usage. The only new table is `coding_helpers`, for a worker's own sub-agent summaries, because those are not sessions. The spec key `coding.max_children_per_session` was added to `@maipai/spec` first (spec-v0.1.617) and pinned here.
