# Coding chats: the pull request and checks loop (2026-12-25)

A coding chat shows its branch and pull request, reads the checks on the person's own git host, and brings a failure back as a "needs you"
card that is one tap from a fix attempt. Adults only. Architect item `CODE-PR-DESIGN-01`. Design only: no code is written.

This note amends [local-coding-2026-10-17.md](local-coding-2026-10-17.md) (section 4, git) and fills backlog row `CODE-UX-05`. It adds a
read of check status, one stored pull request record, and the path from a failed check to a fix turn. It changes no gate and no rule.

## 1. What exists today (read from code, origin/main 2ca105789)

| Piece | Where | State |
|---|---|---|
| A person's own git host connection (GitHub, Gitea), pasted token, encrypted, revocable | `backend/src/lib/gitConnections.ts`, table `git_connections` | Built. No minor can connect (`gitConnectionRefusal`) |
| Push from a clean copy after a secret scan, token only through a credential helper | `lib/gitHost.ts`, `lib/codingShare.ts`, `lib/codingProjects.ts` `pushWorktree` | Built for sessions and for worktrees |
| Open a draft pull request | `lib/codingPullRequest.ts` `createCodingPullRequest`, `POST /api/code/sessions/{id}/pull-request` | Built for a session whose repo is a hosted one. A worktree has no pull request path |
| Where a pull request is stored | `coding_sessions.pull_request` (`{url, number, draft}`) | One per session. Nothing on a worktree, no state, no head commit |
| Check status | none | No read, no store, no event kind, no kit part |
| "Needs you" | `lib/codingBridge.ts` (question and held approval), `waitingReason` in `lib/codingSessions.ts`, notification `coding.needs_you` | Built, raised only inside a running turn |
| A message sent for the person by Home | `submitTurn`, `sendMessage`, `answerQuestion`, `resumeTurn` in `lib/codingTurns.ts` | Built. The text is stored as the person's own message; no "from checks" marking |
| Paced outbound reads | `guardedGet` in `lib/outbound.ts` (per-host token bucket, no redirects by default) | Built. The pull request POST calls `guardedFetch` with no bucket |
| Privacy page rows | `lib/privacy.ts` | No row for a git host, although the token check, push and pull request calls already exist |
| Core jobs | `ensureCoreJob`, handler map in `lib/scheduler.ts`, quiet jobs return `IDLE` | Built |

## 2. Reuse check

| Need | Looked at | Choice |
|---|---|---|
| Talk to the GitHub and Gitea REST APIs | Octokit, the Gitea JavaScript SDK, the planned Gitea MCP connector of `AGENT-SVC-01` | None of the three. The hub already has one paced, guarded path for these hosts (`guardedGet`, `guardedFetch`, the token bucket, the private-host refusal) and the calls already built use it. This note adds five GETs and one PATCH on that path. An SDK brings its own fetch, retries and throttling beside the single choke point the third-party rule requires, for calls that are one line each. The MCP connector is a read-only tool for the model; here Home reads on the person's behalf and no model picks the call |
| The Gitea credential | `AGENT-SVC-01` says it is one definition shared with `CODE-GIT-01` | The same `git_connections` row and the one reader `gitCredentialFor`. No second store. When `AGENT-SVC-01` is built it reads this row too |
| Pull request row and checks list | Kit `List`, `Badge`, `ui/status`, elements `step-list`, `status-card`, `pending-actions` | Compose `List` rows with `Badge` and `Status`. No new Element. Only if a failed check cannot be shown with `Status` as shipped does `step-list` gain a `failed` state in `commons` first |
| The card that asks | Elements `approval-card` and the question card already drawn in the thread | Reused as shipped |
| Background reads | `ensureCoreJob` and the scheduler | Reused; no new loop |
| Storing the pull request | `coding_sessions.pull_request` | Kept for old rows, replaced as the place of record (section 3.1) because a worktree needs one too and one table is one definition |

## 3. The design

### 3.1 One pull request record

A new spec record, `coding-pull-request`, is the one place a pull request lives. Fields: id (`cpr-`), person, session (optional),
worktree (optional), connection id, host kind, number, link, draft, state (`open`, `merged`, `closed`), head commit, checks
(section 3.3), checked-at, fix attempts, provenance and clock stamp. It is owner only, like the session it belongs to.

- A session with a worktree stores its pull request against the worktree; an older hosted-repo session stores it against the session.
- The migration copies each existing `coding_sessions.pull_request` value into the new table. The column stays, nothing writes it
  after that, and a later migration drops it. The session wire field `pull_request` keeps its keys (`url`, `number`, `draft`),
  now read from the record, and only gains `state` and `checks`.
- One open pull request per branch. Asking again returns the one that exists, as today.

### 3.2 Open and update

- **Open** keeps today's flow and brake: the person taps, confirms, the secret scan and push run, then one POST. New: the same
  function serves a worktree (`POST /api/code/projects/.../worktrees/{id}/pull-request`), and the POST goes through the same
  per-host bucket as the reads.
- **Update** is a push of the same branch (already built) plus an optional `PATCH` of title and description from a small edit
  dialog. Both are person taps behind the existing confirm step. Draft to ready is a link to the host for GitHub in this note.
- Only `maipai/` branches, never the default branch, never forced. Unchanged.

### 3.3 Reading checks

One module, `lib/codingChecks.ts`, is the single reader. For the head commit of an open pull request it reads:

| Host | Calls (GET, the person's token, official REST API) |
|---|---|
| GitHub | check runs for the commit, the combined commit status, and the pull request itself for its state |
| Gitea | the combined commit status and the pull request itself |

It folds the answers into one summary: `none`, `pending`, `passing`, `failing` or `unknown`, plus up to 30 rows of
`{name, state, link}`. A token without the read scope, a host error or a timeout gives `unknown` and a plain line ("Home could not
read the checks. Your token may need read access to checks."); it never fails a turn, a send or the pane (rule 6).

For a failing row, the fix message carries what the host itself reports for that check: its title, summary, and up to 50
annotations (file, line, message). Fetching raw job logs is a later slice, because that call redirects to a second host.

**Request budget (the org rule: a person's pace, back off on the first signal).**

- A quiet core job, `coding.checks_watch`, runs every minute and returns `IDLE` when nothing is due. No timer per session.
- A pull request is watched only while it is open, its checks are `pending` or `unknown`, and its last push is under 6 hours old.
  When every check has finished, watching stops until the next push.
- Per pull request: first read 30 seconds after a push, then every 1, 2 and 5 minutes (5 at most). At most 3 GETs per read. Reads
  send the stored `ETag`, so an unchanged answer is a 304.
- One bucket per connection and host: capacity 10, refill one request per 5 seconds, shared with the POST and PATCH.
- A 429, a rate-limit 403 or a sign-in demand stops all watching for that connection until the reset time the host names (15
  minutes when it names none), doubling to 2 hours. A 401 marks the connection failing, as the pull request call does today.
- Opening the Changes tab reads once if the last read is older than 60 seconds. "Check again" is a button. The browser runs no
  timer for this: new results reach an open chat on the session stream.
- Sent: owner and repository name, commit id, pull request number, title and description the person wrote. Never sent: household
  or people data, chat or companion text, memory, any id of ours.
- The privacy page gains rows in the same commit as the first read: token check, push, pull request, and check reads, each shown
  only while the person has a connection to that host. The first two cover calls that exist today with no row.

### 3.4 A failure comes back as "needs you"

When a read turns a pull request from not failing to `failing` for a head commit not yet reported:

1. Home appends a `checks` part to the session thread (new transcript part kind, authored by Home, marked "From checks"): the
   pull request number, the failing check names and links.
2. The session goes to `needs_you` with the waiting line "Checks failed on your pull request" and the existing
   `coding.needs_you` notification fires (no repository, branch or check name in the notification or in any log line: rule 6a).
3. The card offers **Fix it** and **Not now**. Fix it sends one message to the session's own worker through `sendMessage`, stored
   as a `checks` message, not as the person's words. Not now clears the waiting state and keeps the card.
4. The host's text is outside text: the session is marked tainted before the message is sent (the existing taint), the text is
   passed through `redactCredentials` and capped at 20,000 characters, and nothing in it is read by a word rule (rule 1).
5. The fix turn runs like any turn: same mode, same brake, same queue lane as the session's worker. It can edit and commit. Push
   stays the person's tap, on a "Fix is ready: push it" card. A pass after that push writes a `checks` part "Checks pass" and
   raises nothing.

As built (`CODE-PR-05`): the fix-ready card is its own thread card, raised when a fix turn ends with commits not yet pushed, and its
only button is the existing Push tap behind its confirm.

A session that is working when the failure arrives gets the card when the turn ends; a queued or blocked session keeps its state
and gets the card when it is next idle.

### 3.5 Fix by itself (off by default)

A per-session switch, "Fix failing checks by itself", skips the Fix it tap: Home sends the `checks` message when the failure
arrives. It is offered only to the session's owner, shows a second yes, and stops after 3 fix attempts on one pull request with a
"needs you" card (the same count as the three-failure block of unattended runs). It never pushes. The limits:

- Only a person's tap in the session sets the switch. The `code` tool and the worker cannot set or read it.
- Home sends only to a session that is idle and not stopped, paused, blocked or archived. It never starts a session and never
  wakes one the person stopped; otherwise the card of section 3.4 waits as usual.
- Held approvals, questions, apply and push stay taps. The model never allows, answers or applies.

As built (`CODE-PR-07`): the switch is stored on the pull request row, not on the session, so it follows the pull request and turns
off when that pull request closes.

### 3.6 Who may use it

Signed-in adults that Code admits, on their own sessions only. Every new function starts with one gate, `requirePullRequestAccess`:
`requireCodingAccess`, then the adult band, then ownership. A teen with a Code grant is refused here by its own test, not only
upstream by the missing connection. Adult only holds until the minor grant of
[local-coding-2026-10-17.md](local-coding-2026-10-17.md) section 3.7 covers git hosts; that change would be its own note. The watcher skips any pull request whose person is no longer admitted (Coding off, paused,
person disabled, connection revoked), with zero host calls. Nothing is shown in a shared conversation.

### 3.6a Review comments beside the diff (`CODE-PR-08`, as built)

A read-only reader of the review comments on the session's stored pull request.

- **Reads only.** One GET to the host, through the same guarded path and bucket as the checks reader. It posts, resolves and replies to nothing.
- **Who and where.** Connected hosts only, and only for the adult owner of the session, through `requirePullRequestAccess` (section 3.6).
- **Bounded and stored nowhere.** A cap on comments and on each comment's length, run through `redactCredentials`. Nothing is written to the database or the transcript; each open of the Changes tab reads again.
- **Where they show.** Under each file's diff, each marked "Line N", because the kit diff has no per-line slot yet. The row `CODE-PR-08` stays open until `CODE-KIT-01` gives that slot and the comments move onto their lines.
- **Scope.** Session pull requests only. Worktree pull requests (`CODE-PR-04`) are not read yet.
- **Host differences.** Gitea returns the newest reviews, so an old review on a long pull request may not show. GitHub has no resolved flag in this read, so a resolved thread still shows.

### 3.7 What the person sees

| Place | Shows | Part |
|---|---|---|
| Changes tab of the right pane | A pull request row (number, title, Draft or Open or Merged, link) and the list of checks under it, Check again, Edit | Kit `List` rows with `Badge` and `Status` (section 2) |
| Status footer | One more fact beside the branch: "PR 12, checks failing" as words | Existing footer facts; no new dot or banner (rule S6) |
| Thread | The "From checks" card with Fix it and Not now; "Fix is ready: push it" | Existing question card; the `checks` part reuses `status-card` |
| Sidebar row | The existing needs-you badge and second line "Checks failed" | Unchanged parts |
| Projects, worktree row | "Open pull request" beside Push, and the pull request badge | Existing `Button`, `Badge`, `Dialog` |

No Home wrapper and no shape-changing class (rule 9); a kit change, if one is needed, lands in `commons` and is pinned first.

## 4. Records and settings (spec first)

1. `commons/spec`: new record `coding-pull-request`; `coding-event` gains kinds `pull_request_updated`, `checks_failed`,
   `checks_passed`; the transcript part vocabulary gains `checks`; `coding-session.pull_request` gains optional `state` and `checks`;
   the session state list gains `blocked`, which the hub already uses. All additive.
2. Home: table `coding_pull_requests`, the next free migration and schema version after sub-sessions (0304 and 247 are taken).
3. Settings: `coding.checks_watch` (admin, on by default while any person has a connection; off stops every read). Timeout
   `codingChecksMs` in `lib/timeouts.ts`.

## 5. Rule check

| Rule | How this note keeps it |
|---|---|
| 0 and 10, age and surface gates | Adult only, its own gate and tests; no minor path |
| 1, the model decides | No word rule reads a check name or log; the worker gets the host's text as given |
| 1, third and fourth amendments | The person taps Fix it, or turned the switch on; the model never allows, answers or applies; push is a tap |
| 6, a failed tool never fails the answer | Every host failure is `unknown` plus a plain line |
| 6a | Logs, notifications and admin views carry no repository, branch, check name, link or pull request number |
| 9 and 9b | Kit parts as shipped; any addition is made in `commons` first |
| 11 | The fix turn is an ordinary Code turn on the session's worker; no new runner |
| 12 port list | Push, pull request and owner-only stay; the needs-you notice is reused |
| S6 | Status rides the needs-you state, the stream and existing facts; the only loop is one core job on the hub |

## 6. Slices (proposed rows for `docs/BACKLOG.md`, "Local coding")

| Row | Scope | Waits on |
|---|---|---|
| `CODE-PR-01` | Spec record, event kinds, part kind, state fix; tag and pin | Nothing |
| `CODE-PR-02` | `lib/codingChecks.ts` reader with bucket, ETag, back-off and scrub; POST through the bucket; privacy rows; tests on a fake host | `CODE-PR-01` |
| `CODE-PR-03` | Kit, only if needed: `step-list` `failed` state; tag | Nothing |
| `CODE-PR-04` | Table, migration, copy of old values, worktree pull request route, `requirePullRequestAccess` | Sub-sessions migration 0304 on `main` (number order) |
| `CODE-PR-05` | `coding.checks_watch` job, the `checks` part, needs-you, Fix it, the fix-ready card | `CODE-PR-02`, `CODE-PR-04` |
| `CODE-PR-06` | Changes tab, footer fact, thread card, worktree row | `CODE-PR-03`, `CODE-PR-05`, and the chat revamp's pane and thread files being quiet |
| `CODE-PR-07` | Fix by itself, with the 3 attempt stop | `CODE-PR-05`; sub-session usage roll-up after the worker registry (0303) |
| `CODE-PR-08` | Review comments beside the diff | `CODE-KIT-01` |

`CODE-UX-05` closes when `CODE-PR-05` and `CODE-PR-06` are done. `CODE-PR-04`, `-05` and `-07` are the risky surface (migration,
credentials, gates): full check, review, then land.

## 7. Left out on purpose

- A Gitea on a private home address: the outbound guard refuses private hosts today. It needs its own note (an admin list of
  allowed home git hosts).
- Raw job logs, merge from Home, GitLab, sign-in by device flow, and a push without a tap.

## Supersedes

- Storage: `coding_sessions.pull_request` stops being the place of record for a pull request. The new `coding_pull_requests` table
  replaces it (section 3.1); the column is kept unwritten and dropped by a later migration.
- [local-coding-2026-10-17.md](local-coding-2026-10-17.md) section 4: "one pull request per session" becomes one open pull request
  per branch, stored per worktree where the session has one.
- [coding agents from Chat](../plans/chat-code-2026-12-16.md): unchanged for the `code` tool. This note adds one Home-sent message
  kind (`checks`), bounded by section 3.5.
- `CODE-UX-05`: this note is its design; where the row says "send a failing check to the agent as a message", section 3.4 is how.

## Decisions for Jesse

None blocking. Two choices were made here and can be reversed: push always stays a tap, even with "Fix by itself" on; a home
Gitea on a private address is left for a later note.

## Architect verdict

APPROVED on the second pass, 2026-12-26 (first pass REJECTED: no reuse check, Supersedes incomplete). Conditions on the slices:

1. A summary of `none` counts as pending for the first 5 minutes after a push.
2. A scope refusal (403 that is not a rate limit) stops watching that pull request until "Check again" or a reconnect.
3. Every read that carries the token sets `redirectCap: 0`.
4. Check states map to kit `Status` with a word beside it, never its default label.
