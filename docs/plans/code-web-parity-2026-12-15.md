# Code and Chat web parity with a reference coding client (design plan, 2026-12-15)

Build five things on the web: a sentence read-aloud player, four Code transcript parts, find and paging in the kit Thread, a sandbox terminal over a websocket, and the missing New session pickers. Skip the separate New session sheet. Defer the computers model.

Page type: design plan (a working record, never published as a docs page). Audience: developer. Status: proposed, for the architect's verdict (item `CODE-WEB-PARITY-2026-12-15`). Phone clients are out of scope. Nothing here is built.

Source: mockups and screen recordings of another coding-session client, reviewed 2026-12-15, checked against `origin/main` of Home (this worktree), the pinned kit `ui-v0.5.949`, spec `spec-v0.1.555` and the Stack at `d2460e8e`.

## Supersedes

- `docs/design/local-coding-2026-10-17.md` section 3.4, "its ask-the-user tool off (the person steers through the queue)": item C2 turns one ask tool on.
- The same note, section 3.3, "Terminal (every command's output in order)": the replay stays as a pane tab, and a live terminal joins it as a main view (items T1 to T4). This is also `CODE-UX-06`'s first half.
- `frontend/src/dev/elements-adoption.json`, `read-aloud`: verdict `wire-after` ("deferred until per-word timing") becomes `wire-now` for the sentence variant (item R2).
- `CODE-ATTACH-01` is not superseded. Section "How the terminal relates to CODE-ATTACH-01" says why.

## Verdicts

| # | Feature | Verdict | Reason |
|---|---|---|---|
| 1 | Read-aloud player, sentence highlight, previous, pause, next, stop, counter | Rebuild | The kit `ReadAloud` is word-timed and unwired. A sentence queue needs no engine timing and is exact |
| 2a | Numbered question card | Build | The kit has `QuestionFlow` and `OptionList`. The agent has no way to ask today |
| 2b | Permission-mode line under the composer | Rebuild (small) | The mode pill is already in the footer. It lacks one line of help per mode and the "runs on" facts |
| 2c | "Ran N commands" grouping | Build | Code switches grouping off (`ToolGroup: Plain`). The kit trigger can only say "N tool calls" |
| 2d | Files-changed strip with "All N files" | Build | Changes exist only in the right pane. Nothing in the transcript links to them |
| 2e | Scroll to bottom | Skip | Already drawn by the kit Thread that Code mounts |
| 3a | Find in chat (Command F) | Rebuild | Chat has it, as Home code that edits kit styles by hand. Code has none. Move it into the kit |
| 3b | Show earlier messages | Build for Code, defer for Chat | Code polls its whole transcript every second. Chat's branch tree needs every turn, so paging waits for a measurement |
| 4 | Browser terminal | Build | No PTY, tmux or terminal stream exists. The Stack's `exec` and the hosted browser relay are the base |
| 5a | New session dialog | Skip the sheet, build the pickers | Command N already opens the New session page the owner chose on 2026-11-22. The folder and environment pickers are `CODE-UX-02` |
| 5b | Computers model | Defer | Home talks to one Stack. A second place to run needs a design of its own |

Also in the mockups and already built, so no item: the queued bubble with a cancel (`MessageQueue` with `onCancel`), the "@" file picker (`ComposerMentions` over the workspace tree), the Changes side panel (`ChangesTab` with `CodeDiff`), Command N (`ChatShortcutRegistration`). One small gap: a queued row says "Message 1 is waiting" because `view.queued_messages` carries ids only. Item C5 adds the text.

## What the code says about each claimed gap

| Claim | Checked in | Finding |
|---|---|---|
| No read-aloud player | `commons` `ui/src/elements/read-aloud.tsx`; `frontend/src/apps/chat/chatSpeechAdapter.ts`; `elements-adoption.json` | Partly wrong. Chat has a Speak and Stop action that reads a whole reply through `POST /api/tts`. The kit `ReadAloud` Element exists but is unused, word-based, with no previous, next, stop or counter. Code passes no speech adapter, so it has no Speak at all. `frontend/src/shell/reader/useArticleListen.ts` already reads paragraph by paragraph with a prefetch: the pattern to copy |
| No question card | `backend/src/lib/codingOpencode.ts`, `codingBridge.ts`, `codingTranscript.ts` (`CodingPart`) | Real gap. `opencode run` cannot ask mid-run, the ask tool is off by design, and no part type carries a question. The kit `QuestionFlow` is vendored and unwired |
| No mode line | `CodeThread.tsx` `codeComposerModes` (`placement: "footer"`); kit `ComposerFooterControls` | Mostly wrong. The pill with Ask before changes, Auto edit and Plan sits under the composer. `ComposerModeData` has no description field, and nothing says which folder the session runs in beyond the header's second line |
| No command grouping | `CodeThread.tsx` `THREAD_COMPONENTS` (`ToolGroup: Plain`); kit `tool-group.aui.tsx` | Real gap, with a reason. Code maps approvals, stops and notices to tool-call parts, so the default group would fold an approval card out of sight. Grouping needs those parts kept outside the group first |
| No files-changed strip | `SessionTabs.tsx`, `codingChanges.ts`, `GET /api/code/sessions/{id}/changes` | Real gap in the transcript. The data exists per session, not per turn |
| No scroll to bottom | kit `thread.aui.tsx` `ThreadScrollToBottom`; Code's `viewport` options | Wrong. It is there |
| No find in chat | `frontend/src/apps/chat/ChatThreadExtras.tsx`; kit `conversation-search.tsx`, `messagesForSearch`, `useScrollToMessage` | Wrong for Chat, right for Code. Chat has Command F, a count, next and previous. It finds one hit per message, marks nothing in the text, and sets padding on the kit viewport from Home code |
| No "Show earlier messages" | `chatHistoryAdapter.ts` `load()`; `codingTranscript.ts` `listCodingMessages`; `SessionView.tsx` (1 s poll) | Real gap in both. Both load every message |
| No terminal | `SessionTabs.tsx` `TerminalTab`; Stack `routes/sandboxes.ts`, `lib/sandbox.ts` | Real gap. The tab replays stored command output. The Stack serves `exec` as NDJSON with no TTY. The sandbox image (Alpine, OpenCode 1.19.6) has no tmux |
| No New session choices | `NewSession.tsx` (`EnvironmentSlot` returns null), `codeApi.ts` (`DEFAULT_ENVIRONMENT_ID`) | Partly right. Repository, branch, mode and level are there. A hub folder and an environment cannot be picked. `CODE-UX-02` is open for exactly this |
| No computers | spec `coding-environment`, `coding-session`; `lib/stack/client.ts` | Right. No record names where a sandbox runs, because there is one Stack |

## Data and wire shapes

Spec first (`commons/spec`, additive, one tag):

- `spec/voice/ts/sentences.ts`: `splitSentences(text: string, locale?: string): string[]` over `Intl.Segmenter`, skipping fenced code and tables. The backend already segments sentences in `lib/turnShared.ts`; that copy moves to this one when its own slice ports it (rule 12, port before delete).
- No new setting. The Terminal view uses the existing coding grant (decided 2026-12-15); admins can change it per person.
- `coding-event` kinds `terminal_opened` and `terminal_closed`, with a duration and byte counts only.

Home transcript parts (`backend/src/lib/codingTranscript.ts` `CodingPart`, mirrored in `frontend/src/apps/code/codeApi.ts`; additive):

```ts
| { type: "question"; request_id: string; question: string;
    options: { id: string; label: string; description?: string }[];
    allow_text: boolean; status: "pending" | "answered" | "dismissed";
    answer?: { option_ids: string[]; text?: string } }
| { type: "changes"; files: { path: string; additions: number; deletions: number; binary: boolean }[]; total: number }
```

Home routes (additive; no existing response changes shape):

- `POST /api/code/sessions/{id}/questions/{request_id}` with `{ option_ids: string[], text?: string }` answers 200 `{ ok: true }`. The answer is stored on the part and sent as the next message through `--continue`.
- `GET /api/code/sessions/{id}/messages?after=<seq>` returns the same array, only newer rows (the poll).
- `GET /api/code/sessions/{id}/messages/page?before=<seq>&limit=<1..100>` returns `{ messages, has_earlier }`.
- `view.queued` gains `{ id, text }[]` beside `queued_messages`.
- `GET /api/code/sessions/{id}/terminal` upgrades to a websocket (next section).

Read-aloud adds no route. Each sentence is one call to the existing `POST /api/tts`, so every gate that route applies today still applies.

## The terminal in detail

**What it is.** A second main view of a Code session, chosen with a Chat or Terminal switch in the session header. It shows a tmux session that lives inside that session's sandbox machine.

**Which process owns what.**

- tmux runs inside the sandbox machine as the `agent` user. One tmux session per sandbox, named `main`. It dies with the machine (15 idle minutes, or Stop). The workspace folder survives, as today.
- The Stack owns the PTY. It runs `container exec --tty --interactive --user agent <machine> tmux new-session -A -s main` through Bun's built-in terminal support in `Bun.spawn` (present in the Bun the repos use, 1.4.3; the spike confirms it under the Stack's pinned Bun). No native PTY module is added. Home never spawns a process (Engine boundary: the Stack acts).
- Home owns who may attach, and relays bytes. The browser never talks to the Stack.

**Path of one keystroke.** xterm in the page, then a websocket to Home `GET /api/code/sessions/{id}/terminal`, then Home's websocket to the Stack `GET /stack/v1/sandboxes/{id}/terminal`, then the PTY, then tmux. This is the hosted browser relay's shape (`backend/src/routes/browserStack.ts`, `lib/browserRelay.ts`, Stack `routes/browserStream.ts`), reused, not invented.

**Frames.**

| Direction | Frame | Meaning |
|---|---|---|
| Server to page | binary | PTY bytes |
| Server to page | text `{"t":"ready","cols":120,"rows":32,"window":"shell","fresh":true}` | Attached. `fresh` is true when tmux had to start |
| Server to page | text `{"t":"exit","code":0}` or `{"t":"error","code":"not_running","say":"..."}` | Ended, with a plain sentence |
| Page to server | binary, 64 KiB at most | Keys |
| Page to server | text `{"t":"resize","cols":N,"rows":N}` | Clamped to 20 to 400 by 5 to 200 |
| Page to server | text `{"t":"paste","text":"..."}` | 16,000 characters at most, refused whole when longer (the hosted browser's `CLIP_MAX_CHARS`) |

**Auth and gates, in order, at Home's upgrade.** Signed in with a session cookie on the person's own written screen (`sessionKeyOf`, never a device token or a shared surface); the page's origin is this Home (`sameHostOrigin`); `codingSessionRefusal(person)` passes (Coding on, not paused, the person allowed); the session belongs to the person; one socket per person per session, a second one closes the first. Home then calls the Stack with Home's token over loopback or the paired link. The Stack checks the token and the origin as `browserStream.ts` does. The kill switch that stops every sandbox also ends every PTY, and Home closes its sockets when `coding.paused` turns on.

**Sandbox.** Nothing about the machine changes: one mount (`/workspace`), the host-only network with no resolver, the network lock, the `agent` user, no git credential, no route but the gateway. A person at the shell can do what the agent can do and no more. Push, pull request and a new host stay Home-side actions behind a click, so the tool brake is not bypassed. The image gains one package, tmux (`apk add tmux`, ISC license), at image build.

**Which CLI runs, and why.** Window `shell` is a login shell (`bash -l`) and ships first. Window `agent`, shipped second, runs the same pinned OpenCode in its own terminal interface on the session's existing OpenCode store (`opencode --continue`). OpenCode is chosen because it is already in the image, pinned by sha256, measured with the household's coding model, and its session store is the one Home's turns use, so Chat and Terminal show one conversation. It talks only to `/code/v1` with a session key, so the gateway's floors, queue, caps and a minor's protections hold in the terminal exactly as in Chat, and only the Stack runs a model (rule 11). No second CLI ships: each would need its own measured prompt and wire check.

Two things the `agent` window needs before it ships:

- A driver lock. Home's turn (`opencode run --continue`) and the terminal agent must not write the same store at once. While the `agent` window has a live process, Home holds the composer with a line in the existing composer notice ("The agent is open in Terminal. Close it there to send from here."), and while a Home turn is working the `agent` window is not offered.
- The session key must not ride on a command line. Today `exec` passes `env` as `-e K=V` arguments (the Stack's own open issue). The terminal writes the OpenCode config to a memory-backed file in the machine over the PTY's stdin, and the key is minted per attach.

Work done in the `agent` window is not in Home's transcript. T5 imports it from OpenCode's own export through `mapOpenCodeEvent` and `codingRedact` after the window closes. Until T5, Chat shows one notice part: "Some work happened in Terminal."

**Resize and input.** The page fits xterm to its box and sends `resize` on open and on change, debounced 100 ms. The Stack resizes the PTY and tmux follows. With two viewers tmux uses `window-size latest`. A touch key row (escape, control, tab, arrows) is part of the kit Element for narrow screens, hidden on a wide one.

**Reconnect.** The page retries after 1, 2, 5 and 10 seconds, then every 10. On attach the Stack sends the last 2,000 lines from `tmux capture-pane` and then live bytes, so a reload or a dropped link costs nothing. If the machine stopped, `ready` says `fresh: true` and the view prints one line: "The sandbox restarted, so this is a new terminal. Your files are unchanged." When the page falls more than 1 MiB behind, the Stack drops the backlog and asks tmux to redraw.

**Rule and privacy checks.**

| Rule | Check |
|---|---|
| Chat rule 0, C3 | Adults by default. A child or teen needs the coding grant, an admin-overridable role default. The gateway still applies the minor's floors to every model reply |
| Chat rule 6a | No terminal byte is stored or logged, in Home or the Stack. Scrollback lives in tmux memory in the machine. Events are typed, with ids, milliseconds and byte counts. The terminal is not in a backup or a transcript |
| Chat rule 9b | xterm.js is a renderer from outside shadcn and Kibo. It may enter only as a kit Element with a `UI-DECISIONS.md` ledger row written first. Home imports the Element, never xterm |
| Chat rule 11 | No model runner is added. OpenCode is a client of the gateway |
| S2 | The view is Code's own content area. The switch sits in the header's `end` slot (kit `ToggleGroup`). Nothing new is drawn to the right |
| S6 | Not ready, paused and restarting use the session's existing composer line and state word. No new banner or toast |
| V1 | The machine has no network. When allowed hosts arrive, the fixed deny list applies at the proxy |
| Engine boundary E3, E4 | The Stack starts and sizes the process. Home passes an id |
| `docs/PRIVACY.md` (org) | No outbound connection. xterm.js is bundled at build with no remote font or script. The websocket is inbound on Home's own origin. tmux is fetched at image build, under the image's existing install-time row; T1 confirms that row names the package source |
| Stack limits | The terminal uses `container exec`, so no new port listens on the sandbox network (the hosted browser needed one). The Stack's architect confirms no Limits change is needed |

### How the terminal relates to CODE-ATTACH-01

`CODE-ATTACH-01` lets a person continue a session from a terminal on their own computer. That needs OpenCode's server reachable from outside the sandbox and an auth story for a device Home does not control. The browser terminal needs neither: the person stays in Home, behind Home's gates. Build the browser terminal first. `CODE-ATTACH-01` stays open and later, and can reuse the Stack terminal route with a personal key if it is ever wanted.

## Kit changes in commons, and Home-only changes

In `commons` first (each its own worktree and tag, rule 9(c)):

| Kit change | File | Kind |
|---|---|---|
| `ReadAloud` gains `variant="sentences"`: `sentences`, `index`, `phase` (`loading`, `playing`, `paused`), `onPrevious`, `onNext`, `onToggle`, `onStop`, a counter, a loading row with Stop, `placement="floating"` | `ui/src/elements/read-aloud.tsx` | Additive variant |
| Thread `find` slot: every occurrence counted, hits painted with the CSS Custom Highlight API (as `ArticleView` does), viewport inset handled inside the kit | `thread.aui.tsx`, `conversation-search.tsx` | Additive prop |
| Thread `earlier` prop: `{ hasEarlier, loading, onLoad }` draws the one quiet control above the first message and keeps the scroll position | `thread.aui.tsx` | Additive prop |
| Tool group label: `toolGroupLabel(group)` on `ThreadComponents`, and a way to keep named tools outside the group | `thread.aui.tsx`, `tool-group.aui.tsx` | Additive prop |
| `QuestionFlow` gains `numbered` (1 to 9 keys pick an option) and `collapsed` (one line with the question and an Answer button) | `question-flow.tsx`, `option-list.tsx` | Additive props |
| `ChangedFiles` strip: up to three files with counts, then "All N files" | new `ui/src/elements/changed-files.tsx` | New Element, ELEMENTS-DECISIONS row |
| `ComposerModeData.description`, shown in the mode menu; `ComposerFooterControls` gains a `facts` list ("Runs in: garden") | `composer-parts.tsx`, `thread.aui.tsx` | Additive fields |
| `TerminalView`: xterm.js, fit, the touch key row, `onData`, `onResize`, `write`, tokens for colors and type | new `ui/src/elements/terminal-view.tsx` | New Element, UI-DECISIONS row, new dependency |

Home only: the sentence queue hook and its wiring; the speech adapter for Code; the two part types and their routes; paging; the terminal relay and gate; the header switch; the New session pickers (kit `FolderPicker` and `Select` as shipped). Stack only: tmux in the image, the terminal route, the driver file for the OpenCode config.

## RULES.md conflicts and conditions

None of these is dropped. Each needs the named answer before its item starts.

1. **Chat rule 9, "Custom code in the chat path needs a named gap in this record first."** The read-aloud sentence queue is custom code in `frontend/src/apps/chat/**`. The closest named gap, "sentence-gated speech scheduling with the spoken cue", is about live spoken replies. Either the architect rules that it covers reading a finished reply aloud, or the owner adds a named gap ("the read-aloud sentence queue"). Item R3 waits on this. Verdict expected: NEEDS-RULE-CHANGE or APPROVED with the reading recorded.
2. **Chat rule 9b, "anything else needs a ledger row before a line is written."** xterm.js. Not a rule change: a `UI-DECISIONS.md` row in the same commit as item T3's first line.
3. **Chat rule 9(a) and (b), existing breach found.** `ChatThreadExtras.tsx` writes `paddingTop` and `scrollPaddingTop` onto the kit viewport and positions `ConversationSearch` in a Home `div`. Item F2 removes it by moving the behavior into the kit. Reported, not excused.
4. **S2, "its first tab is always the companion."** `SessionView.tsx` passes Changes as `companionTab` with `avatar={null}`. This plan adds no pane tab and does not widen it, but it is a standing mismatch between `RULES.md` and `code-app-refresh-2026-11-21.md` section 2 that the architect should rule on.
5. **Design record, not RULES.md: local-coding section 3.4 turns the ask tool off.** Item C2 reverses that for one tool. Listed under Supersedes.

No conflict found with chat rules 0, 1, 2, 5, 6, 10, 11, V1, the Engine boundary or C1 to C11.

## Work items

One worktree each. Every Home item ends with `bash scripts/verify.sh code|ui`, a preview at desktop and phone width for UI, and `bash scripts/land.sh`.

**Read-aloud**

- **R1, spec sentence splitter** (S, `commons/spec`). Files: `spec/voice/ts/sentences.ts`, its test. Failing first: `splitSentences("One. Two? ```code``` Three.")` returns three sentences and no code. Done: tag cut, Home pins it.
- **R2, kit sentence player** (M, `commons/ui`). Files: `read-aloud.tsx`, test, showcase. Failing first: with `index={3}` of 25 the fourth sentence carries the highlight and the counter reads "4/25"; Next calls `onNext`. Done: showcase judged in light and dark; tag.
- **R3, read aloud in Chat** (M, `home`; after conflict 1 is answered). Files: new `frontend/src/lib/readAloudQueue.ts` (fetch sentence n, prefetch n+1, previous, next, pause, stop, registers with `shell/audioSession.ts` as `spoken_reply`), `apps/chat/chatSpeechAdapter.ts`, `apps/chat/ChatThread.tsx` (the player in `ThreadViewportExtra`), `elements-adoption.json`. Failing first: a queue test with a fake `/api/tts` where Next during sentence 2 aborts it and plays sentence 3, and Stop leaves no pending request. Done: on the workbench a long reply reads sentence by sentence with the highlight in step, and starting music pauses it.
- **R4, read aloud in Code** (S, `home`; after R3). Files: `apps/code/CodeThread.tsx` (speech adapter on the external-store runtime; text parts only). Failing first: `CodePage.test.tsx` expects a Speak action on an agent message with text and none on a message with only tool parts. Done: an agent answer reads aloud; commands are never read.

**Code chat**

- **C1, tool grouping** (S kit, then S `home`). Files: kit `thread.aui.tsx`, `tool-group.aui.tsx`; Home `CodeThread.tsx`, `codeTranscript.ts` (`groupWords`: "Read 6 files, ran 2 commands"). Failing first: `codeTranscript.test.ts` for `groupWords`; a `CodePage.test.tsx` case where a pending approval is visible while three commands before it sit in a closed group. Done: approvals, questions, stops and notices never fold.
- **C2, question card** (M, `home` backend then frontend; after kit `numbered`). Files: `codingOpencode.ts` (an `ask_person` tool in OpenCode's config whose result tells the agent to stop and wait; verify custom tools under `opencode run` on 1.19.6 first), `codingBridge.ts`, `codingTranscript.ts`, `routes/codingSessions.ts`, `codeApi.ts`, `CodeThread.tsx`. Failing first: a fake-agent test where an `ask_person` event stores a `question` part, the session reads `needs_you`, and the answer route sends the next message and marks the part `answered`. Done: keys 1 to 9 pick an option; the card collapses to one line when scrolled away and after it is answered. The model decides to ask through a real tool call; no reply text is parsed.
- **C3, files-changed strip** (M, `home`; after kit `ChangedFiles`). Files: `codingTurns.ts` (emit a `changes` part at turn end from `git diff --numstat` in the sandbox against the turn's starting checkpoint), `codingChanges.ts`, `CodeThread.tsx`, `SessionView.tsx` (a click opens the pane's Changes tab at that file). Failing first: `parseChangeFiles` unit test; a turn test where three edited files give a `changes` part with three rows. Done: this also fixes `CODE-UX-04`'s "0 files saved".
- **C4, mode help and "runs in" facts** (S kit, then S `home`). Files: kit `composer-parts.tsx`; Home `CodeThread.tsx`. Failing first: kit test that a mode's description renders in the menu. Done: each mode has one line of help; the footer names the folder.
- **C5, queued text** (S, `home`). Files: `codingSessions.ts` view, `codeApi.ts`, `SessionView.tsx`. Failing first: view test expects `queued[0].text`. Done: the waiting row shows the person's own words.

**Find and earlier messages**

- **F1, kit find and earlier** (M, `commons/ui`). Files: `thread.aui.tsx`, `conversation-search.tsx`, tests. Failing first: a thread with "backup" four times in two messages reports 4 hits and registers a highlight per hit; `earlier.onLoad` fires from the top control and the first visible message keeps its place.
- **F2, wire Chat and Code** (M, `home`; after F1). Files: `apps/chat/ChatThreadExtras.tsx` (delete the search state and the padding effect), `ChatThread.tsx`, `apps/code/CodeThread.tsx`, `shell/pages/ChatShortcutReference.tsx` (list Find). Failing first: `ChatThreadExtras.test.tsx` re-pointed to the kit slot; a Code test that Command F opens find. Done: conflict 3 is gone, and `kit-css-override-baseline.json` does not grow.
- **F3, Code transcript paging** (S, `home`). Files: `codingTranscript.ts`, `routes/codingSessions.ts`, `codeApi.ts`, `SessionView.tsx`. Failing first: route test for `?after=` and `/messages/page`. Done: an open session polls only new rows; a 300-message session opens with the last 50 and "Show earlier messages".
- **F4, Chat paging, measure first** (S bench). Open a 500-turn conversation on the workbench and record time to first paint. Build render windowing only if it is over 1 second.

**Terminal**

- **T1, Stack terminal route** (M, `stack`; spike first). Files: `backend/sandbox/Containerfile` (tmux), `lib/sandbox.ts` (`terminal()`), new `routes/sandboxTerminal.ts`, tests with a fake `container` binary. Failing first: a websocket test where input `echo hi\n` returns bytes containing `hi`, and `resize` reaches the PTY. Done on the real machine: attach, type, reload, reattach with scrollback; the five network checks of `CODE-SANDBOX-02` still fail from inside the terminal.
- **T2, Home relay and gate** (M, `home`; risky surface: auth; spec key first). Files: new `routes/codingTerminal.ts`, `lib/codingTerminalRelay.ts`, `app.ts`, `settings/` key, `backend/tests/codeSafety.test.ts`. Failing first: a guest, an ungranted minor, a minor without the terminal key, another person's session, a foreign origin and a device token are each refused; pausing Coding closes an open socket. Done: full `check.sh`, `code-review` at medium.
- **T3, kit `TerminalView`** (M, `commons/ui`; ledger row first). Failing first: `write` reaches the screen buffer, a key calls `onData`, a size change calls `onResize` once.
- **T4, Chat or Terminal switch in Code** (M, `home`; after T2, T3). Files: `apps/code/SessionView.tsx`, new `apps/code/TerminalPane.tsx` (the Element's use site, no box of its own), `codeApi.ts`. Failing first: `CodePage.test.tsx` shows the switch only when the person may use the terminal (absent otherwise, rule C10) and keeps the choice per session. Done: opened and judged at 1440 and 390.
- **T5, agent window, driver lock and transcript import** (M, `stack` then `home`; after T4 and the owner's answer to decision 1).

**New session**

- **N1, the pickers of `CODE-UX-02`** (M, `home`). Files: `NewSession.tsx` (`EnvironmentSlot`, a folder chip over kit `FolderPicker` limited to the person's coding projects folder and readable household folders), `codeApi.ts`, backend only where a list route is missing. Failing first: a session created with a hub folder carries `repo.kind: "hub_folder"` and the header names it. Done: `CODE-UX-02` closes with `--done`.
- **N2, "New session here"** (S, `home`). The session menu starts a new session with the same folder and mode.

Order: R1, R2, C1, C4, C5, F1 in parallel; then R3, R4, C2, C3, F2, F3; T1 to T4 as their own track; N1, N2 last.

## Risks

- `opencode run` may not load a custom tool, or may not stop cleanly after it. C2 starts with a one-hour check; the fallback is OpenCode's server mode, which needs a port to the sandbox and is a larger change.
- A real OpenCode turn in a real sandbox has not run end to end (`CODE-AGENT-01`, `CODE-SANDBOX-01`, `CODE-STACK-01` are open). T1 to T5 depend on the same base. The chat items do not.
- `container exec --tty` behavior under a long-lived attach is unmeasured. T1's spike decides, with `script` as the fallback PTY.
- Reading a long reply sentence by sentence costs one `/api/tts` call per sentence. Prefetch is one sentence ahead only, and Stop aborts it, so the voice engine is never queued deep.
- The terminal shows whatever a command prints. That is already true of command output in Chat, and a minor reaches it only with the coding grant.

## Decisions (owner answered 2026-12-15)

1. **Terminal target: the agent's own interface.** The end state is the coding agent's terminal interface in the browser, as in the reference videos. The shell steps (T1 to T4) stay because the agent interface runs on the same stream; T5 (lock plus transcript import) is on the critical path, not a later extra.
2. **No separate terminal switch for minors.** (Superseded by `docs/plans/terminal-agent-interface-2026-12-16.md`: a guardian holds the terminal switch for a teen or child, and it is off until a guardian turns it on.) The Terminal view is gated by the existing coding grant, the same as the Code chat. Chat follows its own existing grants. Drop the guardian-held terminal switch from the plan; the admin-overridable coding grant already satisfies rule C3.
3. **Computers: both.** A session can run in the hub sandbox or on another computer, like local and cloud sessions in Claude Code. The sandbox ships first. The other-computer path needs its own safety design note (what runs, where, with which files and keys) and an architect verdict before any code, because it departs from the sandbox design (local-coding sections 3.4 and 8). Until then the New session dialog shows the Computer row only when a second host exists.
