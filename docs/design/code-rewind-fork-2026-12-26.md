# Coding chats: rewind to a message and fork from it (2026-12-26)

On one of their own messages in a coding chat, a person can **Rewind to here** (files go back to how they were before that message, the thread keeps every turn and marks
the later ones as rewound, and the rewind can be undone) or **Fork from here** (a new chat starts from those files with the thread before the message, the original
untouched). Owner only, open to the same people Code admits today, every tap behind a confirm step. Architect item `CODE-REWIND-DESIGN-01`. Design plus the first backend slice.

This note extends [local-coding-2026-10-17.md](local-coding-2026-10-17.md) ("Checkpoints", each turn is a checkpoint) and the checkpoint and undo item of the port list
in rule 12 of `RULES.md`. It changes no gate and no rule, and adds no spec record and no column. It builds on the turn-end restore points of
`lib/codingCheckpoints.ts` (Phase 2 branch `wt/clever-yak-p2-checkpoints`, not landed when this was written): the files are that library's job, the thread is this note's.

## 1. What exists today

| Piece | Where | State |
|---|---|---|
| A restore point per turn that changed files, for every worker | `lib/codingCheckpoints.ts` `recordTurnCheckpoint`, called at the end of each turn in `lib/codingTurns.ts`; metadata in `coding_sessions.checkpoints` with the message and turn it belongs to | Built on the Phase 2 branch. Git runs inside the session sandbox on a private index; protected paths are never saved or touched |
| Find a message's restore point | `checkpointFor(sessionId, messageId)` returns the point, or a reason: `none`, `unchanged` (that turn changed no file), `unsupported` (a session on a person's own computer) | Same branch |
| Dry run, restore, fork | `previewRestore`, `restoreCheckpoint` (`confirm: true`; refuses while a turn runs; holds the session; saves the state it replaces as a pinned point, so undo is a restore of that point), `forkFromCheckpoint` (a new session in Ask, no network, mounts or approvals; the files travel as a git bundle) | Same branch |
| Transcript | `coding_messages`, written by `appendCodingMessage` in `lib/codingTranscript.ts` (redacts, takes the next seq, writes the chat copy when parts-first is on, notifies the stream). A part kind is Home code, not a spec record | Built |
| The worker's context | `lib/codingTurns.ts` prepends `compactionContextOf` (`lib/codingTurnTranscript.ts`): the newest `compaction` part's text plus the messages from its `keep_from_seq` up to it. The local worker (Pi) also keeps its own history in the sandbox (`lib/codingPi.ts`) | Built. Compaction is the one way the transcript already rewrites what the worker is told |
| Branch a saved chat | `forkConversationAtTurn` (`lib/conversationHistory.ts`, the "Branch in new chat" item) | Built, unchanged by this note (section 3.5) |
| Kit element | `checkpoint-history` (commons) | Built; unchanged |

The older worktree snapshots of `lib/codingProjects.ts` (taken by a person's tap) are a different store and play no part here.

## 2. Reuse check

| Need | Looked at | Choice |
|---|---|---|
| Put files back, save the state first, undo, hold the session, cap the list | A second snapshot store and restore of my own | None. `lib/codingCheckpoints.ts` is the one implementation; this note calls it and writes no git and no sandbox code |
| Find the state before a message | A new field on the checkpoint; a new column | None. `checkpointFor` for a message whose turn changed files (`to: "before"`); for a quiet turn `checkpointBefore` (`to: "after"`), or the first point's start when none is earlier |
| Mark the later turns as rewound | A column on `coding_messages`; deleting turns | One system message with a new `rewind` part, read where the thread is drawn. Turns are never deleted or edited |
| Rebuild the worker's context | A new reader in the turn engine | The existing `compaction` part: the marker message also carries one whose `keep_from_seq` is its own seq and whose text is the kept thread, in the format `compactionContextOf` already produces |
| Copy a transcript for a fork | A bulk SQL copy | `appendCodingMessage` per message, so redaction, seq order, the chat copy and the stream stay in one place |
| Branch a saved chat | `forkConversationAtTurn` | Kept as it is and not reused (section 3.5) |
| Confirm and audit | A new dialog kind or event kind | The existing confirm dialog (`confirm: true`, checked on the server as Push does) and event `checkpoint_restored`, which the library already writes |
| Kit parts | New Elements | A menu item on the person's message, the existing confirm `Dialog`, and `Badge` and a `notice` row for the marker. Nothing in `commons` changes (rule 9) |

## 3. The design

### 3.1 Which message can be rewound

A person's own message (`role: user`) in a session whose files the library can restore. A session on the person's own computer is refused in words ("not available for a
session on your own computer"), and a message with no restore point yet (its turn is still running) says to wait. The model never rewinds or forks: no tool, no `code`
tool action and no worker call reaches these functions. The library works for every worker, so Claude Code and Codex chats get the file side; their own hidden history
is not reset, which is why the worker side is its own slice (section 7).

### 3.2 Rewind to here

Taps: reply "..." menu, **Rewind to here**. A preview (`POST .../rewind/preview`) lists up to 200 files that would change, or says only the thread moves. Then the confirm
dialog ("Put the files back as they were before this message? Later turns stay in the thread, marked as rewound. You can undo this."). The server, with no turn running:

1. Restores the files through `restoreCheckpoint`. The library holds the session for the whole restore, so a message sent meanwhile is refused with its own line, and saves the
   state it replaces as a pinned restore point, so the rewind can be undone and the 50-point cap cannot drop it.
2. Appends, inside the library's hold (`restoreCheckpoint`'s `inHold` step, so a send in between is refused), one system message holding two parts: `rewind` (`{from_seq, to_seq, checkpoint_id, safety_checkpoint_id}`: the message and every message after it up to now) and
   `compaction` (the kept thread, so the next turn tells the worker only what was kept). If writing the marker fails, the library puts the files back, so files and thread stay consistent.
3. Returns the message's words for the composer. Home never resends it.

A message whose turn changed no file goes to the nearest earlier restore point (or the very start), so the files match the message; when no turn ever changed a file, only the thread moves.

The thread draws turns between `from_seq` and the marker dimmed with a "Rewound" badge and the word beside it (rule S6: no new dot). **Undo rewind** on the marker (also a confirm)
restores the saved state and appends a second marker `{undo_of}` whose `compaction` part holds the whole thread again. It works once, newest first, and only before the person's next
message. A rewind whose saved point is gone says so ("Fork from the earlier message instead").

### 3.3 Fork from here

Taps: reply "..." menu, **Fork from here**, confirm ("Start a new chat from before this message? This chat stays as it is."). The server:

1. Starts a new session from the same restore point with `forkFromCheckpoint`: Ask mode from every mode, the default network (none), no mounts, no approval and no grant copied. When no turn ever changed a file it
   starts a plain new session of the same place, which has the original files.
2. Copies the messages before the chosen one through `appendCodingMessage`. An unanswered question and every approval are not copied, a review is copied as done, a `compaction` part is rebuilt. The last
   message is a `compaction` part holding the thread so far, so the worker is told what the fork carries.
3. Adds a `notice` first line "Forked from an earlier chat." (no id, no title, rule 6a) and returns the chosen message's words for the composer. If the library cannot materialize the files it removes the new session itself; if the thread copy throws, the copied messages are removed and the new session goes to the trash with its sandbox ended.

### 3.4 Who may use it

Owner ruling, 2026-12-26. Two things must both hold: the person may use Code, and the session is theirs.

- An adult may rewind and fork their own sessions.
- A teen may only with an admin's explicit Code grant, and only on their own session that runs the local coder. A session that runs an outside agent (Claude Code or Codex) refuses every child and teen, grant or not.
- A child and a guest are refused everywhere.
- Search and export of a coding chat use the same gate.

An unknown and a foreign id answer the same "session was not found". A refused person gets Code's own admission line. No shared conversation shows either item.
The routes ship before any screen: nothing in the app calls them until the UI slice. Until the kit has a user-message action slot, the two actions live in the reply "..." menu (section 3.2 and slice 03).

### 3.5 Branch in new chat stays a different thing

Home already has "Branch in new chat" (`forkConversationAtTurn` in `lib/conversationHistory.ts`): it copies the chosen path of a saved chat into a new chat, as turn rows marked judged, and
never touches files or a worker. A workspace fork also needs files restored from a restore point, a new session and the worker's context rebuilt, and it must copy `coding_messages` through
`appendCodingMessage`. Reusing the chat branch would copy only the chat copy and leave files and session behind. So the two stay distinct. The chat branch keeps refusing a workspace chat for anyone
Code does not admit (`workspaceReadableBy`), and the workspace conversation of a fork is made by the existing lazy triggers. A later note may make one menu item call either, by the chat's kind.

## 4. Records and settings

No spec record and no column changes.

- Part vocabulary: `CodingPart` gains `rewind` (Home code; parts are not a spec record today). When the transcript moves into conversation turns, the `rewind` part kind moves to `commons/spec` first, with the other part kinds, before any screen reads it.
- Events: the library's `checkpoint_restored` stands for the file restore. A thread-only rewind and a fork write the same kind with `detail` of `message_id` and `via`, no text.
- Session link of a fork: none stored. A fork is not a sub-session (`parent` is for delegated work whose usage rolls up). The "forked from" line is a notice.
- Settings: none. The existing Coding on and pause switches gate both.

## 5. Rewound turns in the chat copy, memory, summaries and search (rule 7)

A rewind adds one system message, and both it and the rewound turns reach the chat copy (`conversation_turn_parts` and `conversation_turns`) through `appendCodingMessage`'s write-through. What reads them, checked in code:

| Reader | What happens | Why |
|---|---|---|
| Memory (first pass and hindsight) | Excluded already | Workspace turn rows are written judged (`lib/codingTurnRows.ts`, `judgeStatus: "done"`), and a workspace chat is created untrusted, which the hindsight batch skips (`lib/memoryJudge.ts`). A rewind adds no path in |
| The worker's context | Excluded by this design | Section 3.2: the marker's `compaction` part tells the worker only the kept thread |
| Summaries | No coding reader | `lib/summaryRefresh.ts` holds no workspace reference; retention summaries read a person's own saved turns as they are |
| Search and export | Excluded until Undo | Owner ruling, 2026-12-26: rewound turns are left out of search and export, and come back when the rewind is undone. The thread still shows them dimmed with the "Rewound" badge for the owner. Built in `b59dcfae2` |

The exclusion flags rows that the compare and sweep checks (`codingTurnPartsSweep.ts`) hold equal to `coding_messages`, so those checks stay equal. Slice `CODE-REWIND-04` finishes the screens and the export side.

## 6. Rule check

| Rule | How this note keeps it |
|---|---|
| 0 and 10, age and surface gates | Section 3.4: Code admission plus the owner ruling (adult, or a teen with an explicit Code grant on their own local-coder session; outside-agent sessions refuse every child and teen; children and guests refused everywhere). Owner only, nothing in a shared conversation |
| 1, the model decides; third and fourth amendments | No word rule reads a message. The person taps and confirms; the model never rewinds, forks, allows or applies; the `code` tool gains no action |
| 6, a failed tool never fails the answer | A failed restore or marker write refuses with a plain line; files and thread stay as they were |
| 6a | Logs and events carry no message text, title, branch or path; the fork notice names nothing |
| 7 | Section 5: memory, the worker, search and export never read rewound turns until Undo |
| 9 and 9b | A menu item, `Dialog`, `Badge` as shipped; no Home wrapper, no kit change |
| 12 port list | "checkpoints and undo" stays and gains rewind. The transcript copy goes through `appendCodingMessage`, so the shadow period and the chat copy keep working |
| S6 | State rides the stream and the existing marker; no timer or poll |

## 7. Slices (proposed rows for `docs/BACKLOG.md`, "Local coding")

| Row | Scope | Waits on |
|---|---|---|
| `CODE-REWIND-01` | `lib/codingRewind.ts`, the `rewind` part type and four additive POST routes (`/rewind/preview`, `/rewind`, `/rewind/undo`, `/fork`). Built and tested on real turns | The Phase 2 restore-point library landing first |
| `CODE-REWIND-02` | Worker side: the local worker starts a fresh Pi session after a rewind marker (`lib/codingPi.ts`; its history under the Pi history folder is not reset today, so `--continue` still carries rewound turns), and the outside workers reset their own history; check that `--continue` with no history starts clean on a fork. **Must land before the screens ship** | `CODE-REWIND-01` |
| `CODE-REWIND-03` | Pane and thread: items in the reply "..." menu (the kit has no user-message action slot yet), preview and confirm dialogs, the dimmed turns with the "Rewound" badge and Undo rewind, the composer prefill | The rewind part in spec; the chat revamp's `apps/code`, `apps/chat` and shell files being quiet |
| `CODE-REWIND-04` | Rewound turns left out of search and export until Undo, failing-first, with the sweep and compare checks kept equal | `CODE-REWIND-03` |
| `CODE-REWIND-05` | Move the `rewind` part kind to `commons/spec`, then pin | The transcript moving into conversation turns |

`CODE-REWIND-01` and `-02` touch the transcript, a restore and a worker's context: full check and review before landing, not the plain lander.

## 8. Left out on purpose

- Editing a past message in place (rewind then send does that), merging a fork back, and rewinding another person's chat.
- Rewinding the worker's own hidden state for Claude Code and Codex before `CODE-REWIND-02`, which must land before any screen ships.
- A "rewind to any file state" slider: only the restore points of turns.

## Supersedes

- `lib/codingTurns.ts` `undoToCheckpoint` stays as the receipt Undo; Rewind is a separate path that also marks the thread. The kit `checkpoint-history` sheet is unchanged.
- [local-coding-2026-10-17.md](local-coding-2026-10-17.md) "Checkpoints": "each agent turn is a checkpoint" becomes "and each turn's restore point can be rewound to or forked from".
- "Branch in new chat" (`forkConversationAtTurn`) is unchanged and stays a separate path (section 3.5).
- The earlier ruling that search does not exclude rewound turns ("not excluded, on purpose") is replaced: rewound turns are left out of search and export until Undo (section 5).
- Nothing else is replaced. No earlier note covers a workspace fork.

## Decisions for Jesse

1. Rewind puts the rewound message back in the composer and never resends it (so the person can edit it, as in ChatGPT and Claude). Reversible by a flag on the route.
2. A fork always starts in Ask mode, with no network hosts or mounts, so no permission is inherited.

## Architect verdict

APPROVED with four conditions on the first version, 2026-12-26 (rule 7 section, Branch in new chat kept apart, the part moves to spec, routes inert). APPROVED again on the built version, 2026-12-26, with five documentation conditions, met by this text: the owner gate (3.4), search and export (5), `CODE-REWIND-02` before the screens (7), the reply "..." menu, and the Supersedes line.
