# Supervising an agent in Home, measured against OpenAI's Skydive (design plan, 2026-12-15)

Skydive is live desktop control with four supervision habits: watch, stop, take over, review. Home already has most of them for Code sessions. Build seven small controls on the sandbox. Defer agent browsing and desktop control to their own safety notes.

Page type: design plan (a working record, never published as a docs page). Audience: developer. Status: proposed, for the architect's verdict (item `SKYDIVE-CONTROL-2026-12-15`). Web only; phone clients are out of scope. Nothing here is built.

It sits on top of [the Code and Chat web parity plan](code-web-parity-2026-12-15.md) and edits none of it. Section "How this fits the parity plan" names each item it extends.

## Supersedes

- `docs/design/local-coding-2026-10-17.md` section 3.3, "Allow for this session": item SC5 builds it with a narrower meaning (exact command, or file writes for the folder), not the wider reading the record implies.
- The same note's replay tab, named Terminal: item SC6 renames it Activity once parity item T4 adds the live terminal as a main view.
- `CODE-UX-03` is extended (item SC8 completes it, with `--done`), not replaced. `CODE-UX-04` closes with parity item C3 through SC6.

## What Skydive is

Skydive is a mode of the ChatGPT desktop app for macOS. A person types or speaks a request, and the model carries it out on that person's own computer in real time.

| Question | What the page says |
|---|---|
| What it sees | The whole desktop as a live video feed, plus the person's voice |
| What it acts on | Any app, through pointer clicks, typing and navigation. It can also draw on the screen: circle a control, annotate an app, show a text answer |
| Where it runs | The desktop video and voice audio are streamed to the model. The page never says "cloud" or "on the device"; hosted inference is implied by the streaming and by plan-based usage limits |
| Supervise | The person watches it work, gives feedback and changes direction mid-task |
| Interrupt | An on-screen stop button, Escape twice, or the shortcut that starts a session |
| Take over | The person's own pointer movement outranks the agent's input |
| Approve | For some actions (sending a message, deleting files for good) it asks for review and pauses a few seconds first |
| Safeguards | Checks run on its output and actions in real time and can block one before it happens |
| Retention | No screen images, video or microphone audio are saved. A transcript, a text summary of the screen and a record of actions may be kept when a safety check flags something |
| Speed | The headline claim: more than 10 times faster than the earlier computer use feature, about 2 minutes against 11 on one benchmark, with similar accuracy |
| Who gets it | Paid plans on macOS first, with regional limits; Windows later. Usage draws on the plan's weekly allowance |

Sources: [OpenAI, Meet Skydive](https://openai.com/index/meet-skydive/); for the older computer use feature only, [OpenAI developer documentation on computer use](https://developers.openai.com/ja-JP/docs/computer-use).

### What is not verified

- The page was read through a summarizing fetch, not word for word. Figures above are as that summary gave them.
- A web search found no second source that names Skydive. Press coverage found was about the earlier computer use feature and the 2025 purchase of the team behind a Mac overlay app.
- The page does not state: permission scopes or an app allow list, pause and resume, a person-facing activity log or replay, notifications, how passwords and payments are treated, or whether the review pause proceeds by itself when the person does nothing.
- The developer documentation says the older feature needs screen recording and accessibility permission and an allowed-apps list. Whether Skydive shares that list is an assumption.
- The page points to a system card appendix for safeguards. It was not read.

## What Skydive offers, what Home has, and the gap

"Home today" was read from this worktree on 2026-12-15.

| # | Skydive control | Home today | Gap | Verdict |
|---|---|---|---|---|
| 1 | Sees the whole desktop | Nothing sees a person's desktop. The hosted browser relays frames of a browser that runs on the Stack (`lib/browserRelay.ts`) | No screen source, and a web page cannot read or drive a desktop | Defer |
| 2 | Acts in any app | The Code agent acts inside one sandbox (commands, file writes). Home forces `driver: "person"` on every hosted browser session and wires no agent tool (`routes/browserStack.ts`) | No agent acts outside the sandbox | Defer, own note |
| 3 | Draws on the screen | None | Not possible from a web page | Skip |
| 4 | Watch it work | The transcript streams tool parts; a status line sits above the queue (`MessageQueue running`) | The line does not say what the agent is doing right now or for how long | Build (small) |
| 5 | Redirect mid-task | A message sent while the agent works joins a queue; a queued message can be taken back | No way to say "do this now". The reference client separates steer from queue | Build |
| 6 | Stop at once, three ways | `POST /api/code/sessions/{id}/stop` and the composer's stop control | No key stops a turn | Build (small) |
| 7 | The person's input wins | The Stack has take over and give back for the browser (`handoff`, `resume`). The parity plan's T5 adds a driver lock for the terminal | The session has no single "who is driving" fact the screens share | Rebuild inside T5 |
| 8 | Review before a risky action | `lib/toolBrake.ts`: every action has an effect class and a do, ask or never answer; a run that read outside content asks before a command; push, pull request, a new host and deleting a session need the person's click in every mode. The transcript has an `approval` part | Home is already stricter: it waits for a click and never proceeds on a timer. The card carries only an effect name, and "Allow for this session" from the design is not in the code | Rebuild the card; skip the timed pause |
| 9 | Scoped permissions (not stated for Skydive) | One mount, a host-only network, three modes, a grant per person | Nothing shows a person what this session may do, and nothing remembers an allowance | Build |
| 10 | Real-time safety checks on actions | The brake is code that runs before each action. The gateway applies a minor's floors. A secret scan runs before a push | None worth a model-based monitor | Skip |
| 11 | Record of what happened | `coding-event` rows (command, file write, host, approval, push, checkpoint, stopped) and `GET /api/code/sessions/{id}/events`. No screen in the Code app reads that route | The trail exists and nobody can see it | Build |
| 12 | Replay | Checkpoints with Undo; a pane tab that replays command output | No way to step through a session in order | Build as part of 11; skip recorded video |
| 13 | Pause and resume (not stated for Skydive) | `pauseSession` and `resumeSession` exist in `lib/codingTurns.ts` for the tier lease, with no route. `retry` runs the last message again. At boot every working or waiting session is set to idle | No "carry on from here" after a stop or a restart, and a pending approval is lost at restart | Build |
| 14 | Tells the person when it needs them (not in Skydive: the person is present) | `coding.needs_you` and `coding.session_done` fire to the bell and, if chosen, Telegram. `CODE-UX-03` (show it in the app) is open | The alert does not open the waiting card | Build inside `CODE-UX-03` |
| 15 | Voice requests | Chat has voice; Code has none | A spoken request to a Code session | Defer |
| 16 | Speed tiers and overlay settings | Tiers exist per session | Nothing to copy; local speed is measured, not claimed | Skip |

## Verdicts in one line each

- **Build:** the live action line (4), Send now (5), Escape twice (6), the permission sheet with session allowances (9), the Activity tab with step-through (11, 12), Resume (13), alerts that open the waiting card (14).
- **Rebuild:** the approval card with the exact thing asked and three scopes (8); one driver fact for the session, inside parity item T5 (7).
- **Skip:** on-screen drawing (3), the timed review pause (8), a model that watches actions (10), recorded screen replay (12), overlay and speed settings (16). Each is either impossible from a web page or weaker than what Home enforces in code.
- **Defer:** desktop sight and control (1), which belongs to the other-computer safety note the parity plan already requires; an agent that drives the hosted browser (2), which needs its own note; voice in Code (15).

## The design

One principle ties the items together: **the person always wins, and code enforces it.** At any moment a person can see what the agent is doing, stop it with one gesture, know that an ask-class action waits for a click, and read afterward what happened. None of the four depends on the model behaving.

### Supervision: the live action line

The status line above the composer reads the newest running tool part and its age: "Running a command, 14 s", "Writing 2 files", "Waiting for your answer". The words come from the part's type and count, never from the command text, so one small word table covers every case. It reuses the existing status line and adds no banner (rule S6).

### Interrupt: Escape twice, and Send now

- **Escape twice** within 600 ms stops the turn when the session view has focus and no dialog, menu or find box is open. It calls the existing stop route. The shortcut reference lists it.
- **Send now** on a queued row stops the running turn at the next tool boundary, then sends that message as the next turn on the same agent store, so finished work is kept. The other queued rows stay queued. Plain sending still queues. This is the steer and queue pair the reference client shows.
- Stop keeps its meaning. It ends the turn and clears the queue, as today.

### Takeover: one driver fact

The session view gains `driver: "agent" | "person" | "none"`. Parity item T5's lock writes it. The composer line and the Terminal view both read it, so only one of them is ever live. When an agent later drives the hosted browser, the same fact is set by the Stack's `handoff` and `resume`, and the first key or pointer event from the person takes control.

### Approval: say exactly what, and offer three scopes

The `approval` part gains two additive fields:

```ts
detail?: { kind: "command" | "path" | "host"; text: string }   // passed through codingRedact, 400 characters at most
scopes: ("once" | "session")[]                                 // "session" is absent when the brake forbids it
```

The card shows the exact command line, path or host on the person's own screen, and offers Allow once, Allow for this session and Deny. Keys 1 to 3 pick one, the same `numbered` behavior parity item C2 adds for question cards. A denial may carry one line of text, sent to the agent as the next message. A pending approval and a pending question share one place: the collapsed "waiting on you" line of C2, so a person scrolling back never loses it.

There is no timer. An ask waits until answered, the turn is stopped, or the session's wall clock ends.

### Scoped permissions: the permission sheet and session allowances

Spec first (`commons/spec`, additive): `coding-session` gains `allowances: { id, effect, match, granted_at }[]`.

- `file_write` with `match: "workspace"`: any file in the session's folder. This is what Auto edit already does, limited to this session.
- `command` with `match` equal to the exact command line. The same command runs again without a card. Nothing is parsed, so a chained or wrapped command never matches by accident.
- `host_new`, `push`, `pull_request` and `delete_session` can never be an allowance. They stay the person's click (local-coding section 8).
- A run that has read outside content ignores `command` allowances and asks again, as the brake does today.
- An allowance never widens what the brake answers for the person's role. Where the brake answers `parent_required` or `never`, the "session" scope is not offered.

The sheet opens from the "Runs in" facts parity item C4 adds under the composer. It lists four things in plain words: the folder, the network (none, or the hosts allowed), the mode, and "Allowed for this session" with Remove beside each row. `DELETE /api/code/sessions/{id}/allowances/{allowance}` removes one. Allowances end with the session and are never copied to a new one.

### Activity and step-through

After parity item T4 the live terminal is a main view, which leaves the pane's replay tab named Terminal as well. That tab becomes **Activity**: the session's `coding-event` rows in time order, with command output folded under each command row. The tab count does not change.

- Each row jumps to its message in the transcript.
- A checkpoint row carries Undo, using the existing route.
- Previous and Next step through the rows, moving the transcript with them. That is replay: the record of actions, in order. No screen, terminal bytes or browser frames are recorded, so there is no video to replay.
- The route gains `?after=<id>&limit=` so an open tab reads only new rows.

The kit already ships `timeline`, `tool-timeline`, `activity-feed` and `checkpoint-history`. The item starts by choosing one as shipped; a missing prop goes to `commons` first.

### Resume

- A `stopped` part gains a Resume action when its reason is `user`, `wall_clock` or `error` with code `restarted`. Resume continues on the same agent store with one fixed line from the spec copy, where `retry` re-runs the last message.
- At boot, a session that was waiting on an approval or a question keeps a truthful record: the pending part is marked `dismissed`, and the session shows one `stopped` part with Resume. Today the session is set to idle and the card is orphaned.
- The message queue is checked first. If it lives only in memory, queued rows are written to the session so a restart keeps them.
- Pause and Resume for the tier lease stay with `CODE-UX-11`, which owns that control.

### Notifications when it needs the person

`CODE-UX-03` is the home for this and is extended, not replaced:

- A question part (parity item C2) fires `coding.needs_you`, as an approval does.
- The alert's action opens the session scrolled to the waiting card. The address carries the session id and the part's request id and nothing else.
- The alert's words stay as they are. They name no session, folder or request (chat rule 6a).
- The tab title and the session row show the waiting state, as `CODE-UX-03` already says. No new toast or dot.
- Quiet hours and the per-person channel choices are the existing ones.

### How this fits the parity plan

| Parity item | Relation |
|---|---|
| C1, tool grouping | Used as is. The open group is the live one, and SC1 reads the same parts |
| C2, question card | Extended: SC4 gives approvals the same numbered keys and the same collapsed line; SC8 makes a question fire the alert |
| C4, mode help and "Runs in" facts | Extended: the facts open the permission sheet (SC5) |
| C5, queued text | Extended: the queued row gains Send now (SC2) |
| T4, Chat or Terminal switch | Followed by SC6, which renames the leftover replay tab |
| T5, agent window and driver lock | Extended: the lock is stored as the `driver` fact (SC3 is a condition on T5, not a separate build) |
| `CODE-UX-03`, `CODE-UX-04` | SC8 completes the first; SC6 gives checkpoint rows a true label, which closes the second with parity item C3 |
| Decision 3, other computers | Unchanged. The section below lists what that safety note must answer |

Nothing in the parity plan is replaced.

### What the deferred notes must answer

Skydive is useful as a checklist for the two notes Home still owes.

- **An agent drives the hosted browser.** The Stack already has agent and person drivers, a held action, approve and refuse. The note must set: which tool the model calls, the effect class and brake answer for each browser action, how reading a page taints the run, who may use it (adult owner and admin only today), and what record of visited sites the person keeps, which the hosted browser plan left open.
- **A session on another computer.** Add to the parity plan's list: a visible indicator on that computer while an agent acts, a stop key that works outside the app, the person's keyboard and pointer always winning, an allow list per app and folder, and no stored frames.

## Safety and privacy checks

| Rule | Check |
|---|---|
| Chat rule 0, C3, C7 | No new feature access. Everything here sits behind `codingSessionRefusal(person)`. A session allowance never widens the brake's answer for a role |
| C10 | A person who may not use Code sees none of this. A scope the brake forbids is absent, not locked, and no line names a rule or a role |
| Chat rule 1 | Approval and allowance decisions come from typed fields and exact equality, never from a word list or a reading of the command |
| Chat rule 6 | A stopped or denied action ends in a `stopped` part with a plain line and Resume; it never fails the transcript |
| Chat rule 6a | The live line, the card detail and the Activity tab are the person's own screen and pass through `codingRedact`. Log lines stay typed events with ids, counts and times. Alert words name nothing |
| Chat rule 9 and 9(c) | Every new look is a kit prop or an Element as shipped: `MessageQueue` `onSendNow`, `ApprovalCard` detail, scopes and `numbered`, `PermissionGrant` as the sheet's rows, a timeline Element for Activity. `commons` first, each with its own tag |
| Chat rule 11 | No model runner is added. The agent stays a client of the gateway |
| S2 | Activity replaces a tab and adds none |
| S6 | Status uses the composer line, the session state word, the bell and the browser alert. No new banner, toast or polling loop |
| Engine boundary E3, E4 | Home starts no process. Stop, Resume and Send now are calls on the existing turn path |
| Org `PRIVACY.md` | No outbound connection is added. Nothing is recorded that was not already a `coding-event`. Telegram stays the person's own opt-in channel with fixed words |
| Org `SAFETY.md` | Roles stay presets an admin controls. No protection is added that an admin cannot override, and none is removed |

### Conflicts and conditions

None is dropped. Each needs the named answer before its item starts.

1. **Chat rule 9, custom code in the chat path needs a named gap.** Does not apply. The architect ruled that rule 9's Governs list names `apps/chat/**`, not `apps/code/**`, so SC2a and SC2b need no gap. Recorded here so the reading is not lost.
2. **S2, the pane's first tab.** The parity plan's conflict 4 (Changes passed as the companion tab) still stands. SC6 does not widen it, but it renames a tab in the same pane, so the architect should rule on both together.
3. **Local-coding section 3.3, "Allow for this session".** The design record promises it and the code lacks it. SC5 builds it with a narrower meaning (exact command, or files in the folder). That narrowing is a change to the record and is listed here, not hidden.
4. **Merit against rule.** On merit, a short timed pause before a risky action is faster for a person who is watching. Local-coding section 8 and the brake require a click. The click stays; the cost is one key press (1, 2 or 3).

No conflict found with chat rules 2, 5, 10, 12, V1, E1 to E8 or C1 to C11.

## Work items

One worktree each. Every Home item ends with `bash scripts/verify.sh code|ui`, a preview at desktop and phone width for UI, and `bash scripts/land.sh`. Kit items land in `commons` first and are pinned by tag.

**Phase 1, small and independent (needs only what is on `main`)**

- **SC1, live action line** (S, `home`). Files: `apps/code/codeTranscript.ts` (`liveLine(parts, now)`), `SessionView.tsx`. Failing first: `codeTranscript.test.ts` expects "Running a command, 14 s" for a running command part 14 seconds old, and the waiting line for a pending approval. Done: on the workbench the line changes as a fake turn runs.
- **SC2a, Escape twice stops** (S, `home`). Files: `apps/code/SessionView.tsx`, `shell/pages/ChatShortcutReference.tsx`. Failing first: `CodePage.test.tsx` expects two Escape presses 300 ms apart to call `codeApi.stop` once, one press to call nothing, and two presses with the shortcut dialog open to call nothing.
- **SC7, Resume** (M, `home` backend then frontend). Files: `lib/codingTurns.ts` (`resumeTurn`, boot handling of pending parts, queue persistence if the check finds it in memory), `routes/codingSessions.ts` (`POST /{id}/resume`), `codeApi.ts`, `CodeThread.tsx`, spec copy for the fixed line. Failing first: a fake-agent test where a turn stopped by the person resumes with `--continue` and no repeat of the last message; a boot test where a session with a pending approval ends with the part `dismissed` and one `stopped` part. Done: stop a turn on the workbench, press Resume, and the agent carries on.
- **SC8, alerts open the waiting card** (S, `home`; closes `CODE-UX-03` with `--done`). Files: `lib/codingBridge.ts`, `lib/notificationTypes.ts` (the action link), `frontend` bell and `BrowserAlerts.tsx` only where the link is read, `SessionView.tsx` (scroll to the request id). Failing first: a bridge test where a question part fires `coding.needs_you`; a view test where opening `?request=<id>` scrolls that card into view. Done: the tab title and row show the waiting state.

**Phase 2, after the parity items they extend**

- **SC2b, Send now** (S kit, then M `home`; after parity C5). Files: kit `message-queue.tsx` (`onSendNow`); Home `lib/codingTurns.ts` (`sendNow`: abort at the next tool boundary, then start the queued message), `routes/codingSessions.ts` (`POST /{id}/queue/{message}/now`), `SessionView.tsx`. Failing first: a turn test with two queued messages where Send now on the second stops the turn, runs the second next and leaves the first queued. Done: tried on the workbench mid-turn.
- **SC4, approval card with detail and scopes** (S kit, then M `home`; after parity C2's `numbered`; risky surface: safety gate, so full `check.sh` and `code-review` at medium). Files: kit `approval-card.tsx`; Home `lib/codingTranscript.ts`, `lib/codingBridge.ts`, `lib/toolBrake.ts` (which scopes may be offered), `routes/codingSessions.ts`, `CodeThread.tsx`. Failing first: a brake test where `push` and `host_new` never offer "session"; a bridge test where the card's detail has a planted token removed; a key test where 3 denies.
- **SC5, session allowances and the permission sheet** (spec S, then M `home`; after SC4 and parity C4; risky surface as SC4). Files: `commons/spec` `coding-session`; Home `lib/codingSessions.ts`, `lib/toolBrake.ts`, `routes/codingSessions.ts`, new `apps/code/PermissionSheet.tsx` (kit `PermissionGrant` and `Popover` as shipped). Failing first: the same command asks once and then runs; a different command asks; after an `external_read` event the same command asks again; removing the allowance makes it ask; a minor whose brake answer is `parent_required` gets no "session" scope.
- **SC6, Activity tab** (M, `home`; after parity T4 and C3). Files: `apps/code/SessionTabs.tsx`, `codeApi.ts` (`events`), `routes/codingSessions.ts` (`?after=`, `limit`), `SessionView.tsx`. Failing first: a route test for paging; a tab test where five events render five rows in order, a checkpoint row calls undo, and Next moves the transcript to the row's message. Done: opened and judged at 1440 and 390; no tab is named Terminal in the pane.
- **SC3, the driver fact** (folded into parity T5). Condition on T5: its test also asserts `view.driver` reads `person` while the agent window is live and `agent` while a Home turn works.

**Phase 3, notes before code**

- **SC9, design note: an agent drives the hosted browser** (S, docs; architect verdict before any slice). Acceptance: the note answers the five questions above and names the Stack routes it was read against.
- **SC10, additions to the other-computer safety note** (S, docs; with parity decision 3). Acceptance: the five additions above are in that note.

Order: SC1, SC2a, SC7, SC8 in parallel now; SC2b, SC4 as their parity items land; SC5 after SC4; SC6 after T4; SC9 and SC10 when the owner picks them up.

## Risks

- OpenCode may not stop cleanly at a tool boundary under `opencode run`. SC2b starts with a one-hour check; the fallback is today's abort followed by the queued message, which may lose a half-written file. The checkpoint taken before the message covers that case.
- Exact-match command allowances will feel narrow, since a changed argument asks again. That is the intended trade: a looser match needs command parsing, which is where an injected command hides.
- A real agent turn in a real sandbox has not run end to end (`CODE-AGENT-01`, `CODE-SANDBOX-01` are open). Every item here is tested with the fake agent first, as the parity chat items are.
- The Stack repository was not opened for this plan. What its hosted browser does with an agent driver is taken from Home's forwarder and the Home-side plan, and SC9 must read the Stack first.

## Decisions (owner answered 2026-12-15)

1. **Agent-driven hosted browser: yes, adults only.** Write SC9 (the safety note) next; the feature follows after the Code items.
2. **Session allowances stay narrow.** A command is remembered only when exactly the same; file writes for the whole folder. No command parsing.
3. **Stop keeps the queue.** Stop ends the turn; queued messages stay and wait for the next send.
