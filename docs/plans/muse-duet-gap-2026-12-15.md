# What Home lacks next to Muse, Claude Duet and ChatGPT Dots (design plan, 2026-12-15)

All three are cloud agents that speak first. Home already designed that shape on 2026-10-04 and built the mail, brief and brake parts, but no scheduler starts them. Build the scheduler turn, reply alerts, then the morning note. Skip purchases and cloud computers.

Page type: design plan (a working record, never published as a docs page). Audience: developer. Status: proposed, for the architect's verdict (item `MUSE-DUET-GAP-2026-12-15`). Web and hub only. Nothing here is built.

Read against this worktree on 2026-12-15 (`origin/main` less 10 commits). It edits none of the three notes of the same date. `bash scripts/check.sh --docs` stops at its secrets scan on six findings elsewhere in the tree; a scan of this file alone finds none, and the prose step never ran.

## Supersedes

Nothing is replaced. Three records are extended and one mismatch is reported:

- `docs/plans/assistant-layer-2026-10-04.md` "Queue priority (owner)": decision 1 below asks the owner to move slices 2 and 3 up. Until he answers, that section stands.
- `HEARTBEAT-WIRE-01` is split into two smaller items here (PA1 for mail triggers, MN1 for the brief). The row stays the parent.
- `backend/src/lib/accounts/mailTrigger.ts` header comment "exact sender addresses": item PA2 adds a second match kind beside it.
- Mismatch, not resolved here: owner decision Q2 of the assistant layer gives a teen their own switch for the morning note, while `briefReadonly.ts` `BRIEF_ROLES` admits owner, admin and adult only. See conflict 3.

## What each product is

### Muse (Meta)

Muse is Meta's personal agent, announced in September 2026. It runs on the Muse Spark model, in its own app, inside WhatsApp and on the web. A person messages it like a contact.

- **Speaks first.** It suggests ideas, makes a plan for a goal and moves the work along unasked.
- **Works while closed.** Long tasks continue after the app closes. It comes back when something changed or when it needs a yes.
- **Memory.** It keeps details a person mentioned once and forgets one on request.
- **Connectors and scope.** The person picks which apps to connect and how far: mail can be read only, or read and send. Access can be changed or removed.
- **Actions.** Mail, travel booking, a browser, forms, negotiation, and checkout through a wallet that issues a one-time card.
- **Brakes.** It asks before a sensitive action such as sending mail or buying. A second agent, Sentinel, sits on the same cloud computer and must approve anything that goes to the internet.
- **Where it runs.** One dedicated cloud computer per person, holding the agent, the data and the connected credentials.
- **Privacy controls.** Stored credentials it can use but not read, a full record of past and planned actions, a switch to keep chats out of model training, and a stated wall from the ads systems. A version encrypted with a key only the person holds is announced, not shipped.

Source: [Meta, Introducing Muse](https://about.fb.com/news/2026/09/introducing-muse-personal-ai-agent/). Second source: [Built In, What is Meta Muse](https://builtin.com/articles/meta-muse).

**Which Muse the friend means.** Almost certainly this one. His parts list (a voice layer, a small classifier, an agent model, a memory system, a relay for logic and one for voice, actions split between plain code and the agent) is a proactive personal agent, and "self-hosted" is the contrast with Muse's cloud computer. In this repo "Muse" has so far meant Meta's model family: Muse Glimmer 30B was Home's default chat model (`docs/plans/studio-day-one-2026-09-23.md`, `docs/design/chat-engine-comparison-2026-10-17.md`). The friend means the experience, not the weights. Other products named Muse were not searched; none known is a proactive agent.

### Claude Duet (Anthropic)

Claude Duet is a real product, and it is not a live co-working mode. It is a separate app (phone and web) in which Claude acts as a proactive agent, built on Claude Opus 5.5.

- **Morning brief.** One short note a day on what matters across connected apps.
- **Watching.** It checks connected accounts every few hours and messages only when something needs attention, for example a call that collides with a flight. The person can say which updates they want and how often.
- **One thread.** Everything happens in one ongoing conversation, typed or spoken.
- **Works while away.** It runs on a cloud computer with its own browser, runs scheduled tasks, and the person can watch the browser and take over.
- **Carries over.** Claude memory, skills and connectors come along. The page claims over 6,000 connectors and plugins.
- **Brakes.** It reads and drafts alone and asks before sending or buying. A classifier approves actions. Some actions stay refused even with a yes (trading, moving money). Health and money details are shared only on an explicit instruction.
- **Honest limits.** The page says it can misread a thread or misjudge urgency, and that timing of messages is still being tuned. Background checks draw on the plan's usage limits.

Source: [Anthropic, Introducing Claude Duet](https://claude.com/blog/claude-duet).

### ChatGPT Dots (OpenAI)

A dot is an always-on agent inside ChatGPT with its own cloud computer and browser, launched on 2026-09-29. Section "Proactive alerts" covers it in detail.

Sources: [OpenAI, Introducing dots](https://openai.com/index/introducing-dots/), [OpenAI help, Getting started with your dot](https://help.openai.com/en/articles/20001530-getting-started-with-your-dot), [OpenAI help, Dots privacy, security and safety](https://help.openai.com/en/articles/20001529-dots-privacy-security-and-safety-faqs).

### What is not verified

- Every page was read through a summarizing fetch, not word for word.
- Muse: the first-party page does not mention voice, personality settings or modes. Prices (a free tier, 20 and 100 dollars a month) and reports of it reading mail without permission come from press search summaries only.
- Duet: the launch month (October 2026) and the waitlist come from press. The page's own update note says the preview ended, while its body still calls it a preview. No second first-party page was read.
- Dots: the two help pages were read only as search summaries. The claims "you choose what deserves an update and where it is sent" and "reply from a phone notification" come from one community forum post.
- The owner's example (a reply arrives to mail he sent, the dot alerts him with a summary) is not described on any OpenAI page found. It fits proactive research over a connected mail account. How a dot decides that a message matters is not stated anywhere.

## What we already planned

Home designed this product shape ten weeks ago. `docs/plans/assistant-layer-2026-10-04.md` opens with the thesis that Muse, dots and a third product are one shape: a named thing that remembers, reaches out first, runs errands with brakes and leaves receipts. Its owner decisions Q1 to Q12 are binding.

| Record | What it decided | Status |
|---|---|---|
| `plans/assistant-layer-2026-10-04.md` | Fifteen beats, eleven slices, no agent framework, no outside agent host (Q7), no hosted model (Q10), no model-started message to a child (Q3) | Accepted. Parked behind chat UI and chat quality by "Queue priority (owner)" |
| `plans/agentic-actions-design-2026-10-29.md` | Effect classes, do, ask or never, receipts, Undo, own apps first | Approved (`AGENTIC-DESIGN-01`). Core built |
| `plans/assistant-tools-lists-reminders-alarms-2026-10-30.md` | Lists, reminders and alarms through tools | Built and shipped. Free wording held off: `tools.assist.widened` stays false after two bench runs at 71 and 78 percent against a bar of 95 |
| `plans/agentic-build-plan-2026-11-06.md` | Connectors, the `house` tool, schedules for device actions | Built: `lib/mcp/`, `lib/house/`, `lib/schedules/`, `packages/uptime`. Open: `AGENT-CARDS-01`, `AGENT-SELECT-01`, `AGENT-LIVE-01`, most of `AGENT-SVC-01` |
| `plans/companions-design-brief-2026-09-13.md` | Many companions per person, directness as a companion | Companions app built (`COMPANIONS-APP-01`). Open: `COMPANIONS-MULTI-01`, `AMBIENT-COMPANION-01` |
| `design/talking-companions-2026-11-08.md` | Mouth movement with speech | `TALK-01` built. `TALK-02` to `TALK-11` open |
| `design/local-coding-2026-10-17.md` | The Code app and its sandbox | Fake-agent tests pass. `CODE-AGENT-01` open: no real agent turn has run end to end |
| `design/memory-management-2026-10-25.md` | Machine memory and the job queue, not personal memory | Built. Not relevant to this comparison |

Backlog rows by state:

- **Built:** `ASSIST-BRAKE-01`, `ASSIST-AUDIT-01`, `ASSIST-UNDO-01`, `ASSIST-LISTS-01`, `ASSIST-REMIND-01`, `AGENT-NET-01`, `AGENT-ACTION-BENCH-01` (29 injection attempts), `ACT-POLICY-ALLOWLIST-01`, `NOTIFY-OUT-01` (Telegram outbound), `CODE-NOTIFY-01`, `ATTENTIVE-01`, `MEM-AUDIT-01` to `06`, `COMPANION-RIVET-01`.
- **Built as a seam that nothing calls:** the read-only brief (`lib/accounts/briefReadonly.ts`, `briefQuiet.ts`; `BRIEF_SCHEDULER_ENABLED` is false) and the mail trigger (`lib/accounts/mailTrigger.ts`; `runScheduledMailTriggers` has no caller).
- **Open, and each one matches a Muse, Duet or Dots feature:** `SCHED-02` (a scheduled turn), `HEARTBEAT-01` (morning note), `HEARTBEAT-WIRE-01`, `OPENLOOP-01` (follow up on what you said you would do), `ERRAND-01`, `PROJ-TOOLSTEP-01`, `PRICEWATCH-01`, `ASSIST-NAME-01` (meet your assistant), `MEM-EDIT-01`, `ASSIST-SETTINGS-01`, `BRAKES-01` remainder, `APPROVAL-SCOPE-01`, `EMAIL-DRAFT-01`, `MAIL-ANALYZE-07`, `CLASSIFY-ROUTE-01`, `LIVE-ICLOUD-01`, `LIVE-GOOGLE-01`, `LIVE-MS-01`, `ACTIVITY-01`, `SKILLS-PAGE-02`, `HANDOFF-01`, `NOTIFY-BARK-01`.
- **Named in records, no backlog row found:** `ROUTINES-01`, `TOOL-RESULT-TRUST-01`, `GATEWAY-01` (two-way Telegram), `MODEL-BG-SPEC-01`. `SCHED-02` and `HEARTBEAT-01` depend on the first and last.

One backlog defect found while reading: the status text "harness built 2026-11-28 ... browserBench" is pasted onto `HEARTBEAT-01`, `MEM-EDIT-01`, `EMAIL-DRAFT-01` and `BROWSER-BENCH-01`. It belongs only to the last. The other three have no recorded status.

## Feature table

M is Muse, D is Duet, O is Dots. "Home today" was read from this worktree.

| # | Feature | Who | Home today | Gap | Verdict |
|---|---|---|---|---|---|
| 1 | A turn that starts with no person present | M D O | `lib/schedules/` runs device actions only. `SCHED-02` (`kind: turn`) open | Large | Build first |
| 2 | Alert when watched mail needs you | D O | `mailTrigger.ts`: exact senders, header peek, auth check, 4 an hour. Never runs | Large | Build |
| 3 | Morning brief | D | `briefReadonly.ts`, `briefQuiet.ts` built and switched off. `HEARTBEAT-01` open | Large | Build |
| 4 | Follows up on a stated goal | M O | `OPENLOOP-01` open. Memory has no commitment kind | Large | Build after 3 |
| 5 | Multi-day tasks in the background | M D O | `ERRAND-01`, `PROJ-TOOLSTEP-01`, `PRICEWATCH-01` open | Large | Defer |
| 6 | Named assistant with a personality | O (M unverified) | Companions app, `lib/persona.ts` dials, `lib/companionPersonality.ts`, rule 14. `ASSIST-NAME-01` open | Small | Build |
| 7 | Memory you can see, edit, forget | M D O | `lib/memory*.ts`, `apps/memory`, forget and export. `MEM-EDIT-01` open | Small | Build |
| 8 | Mail, calendar, contacts, files | M D O | `lib/accounts/` (IMAP, Graph, Google; read, send, organize), `packages/mail`, `packages/calendar`. No real-account proof (`LIVE-*-01`) | Small | Build the proof |
| 9 | Thousands of connectors | D O | `lib/mcp/` client, `lib/connectors/instances.ts`, one LAN host per connector | Large | Skip the count |
| 10 | Ask first, receipts, Undo, rules | M D O | `lib/toolBrake.ts`, `tool_audit`, `tool_undo`, kit approval card. `ASSIST-SETTINGS-01` open | Small | Build |
| 11 | A guard between agent and internet | M D O | Code, not a model: the brake, `lib/accounts/taint.ts`, the background allowlist, the injection bench | None | Skip |
| 12 | Read-only while unattended | O D | `BRIEF_READ_VERBS`, enforced at the tool | None | Skip |
| 13 | Reaches you outside the app | M (WhatsApp) O (Slack, Teams) | Bell, browser alerts, Telegram outbound, robot. `NOTIFY-BARK-01` open | Small | Build Bark; skip hosted chat apps |
| 14 | Voice, or a call | D O | Chat voice mode, wake word (`WAKEUX-01`), `ATTENTIVE-01`, `/api/tts`. Code has none | Small | Code: voice note AV5. A call: defer |
| 15 | Cloud computer, watch and take over | M D O | Hosted browser on the Stack, person-driven (`lib/browserRelay.ts`) | Large | Covered by Skydive note SC9 |
| 16 | Buys things | M D | `ERRAND-01` ends at a cart link by design | Large | Skip |
| 17 | Activity view of all work | M O | `ACTIVITY-01a` to `e` built. `ACTIVITY-01` page open | Small | Build with 5 |
| 18 | Skills and plugins | D O | Package host, catalog. `SKILLS-PAGE-02` open | Small | Build, later |
| 19 | One ongoing thread | D O | Many conversations; a brief gets its own | Small | Skip |
| 20 | Continue on another device | M D O | Any browser reaches the hub. `HANDOFF-01` (media) open | Small | Defer |
| 21 | Training and ads controls | M D O | Nothing leaves the home, so no switch is needed | None | Skip |

## Verdicts and rule checks

Each line judges on merit, then against `RULES.md` and the promise.

- **1, scheduled turn: build.** Every proactive feature waits on it. Rule 8 applies: it runs only on a model whose record allows background turns (`MODEL-BG-SPEC-01`). No conflict.
- **2, reply alerts: build.** The owner's own example, and most parts exist. Conditions on rules 1, 6a, 13 and C3 below.
- **3, morning note: build.** Designed, benched fixtures exist. Rule 13: on only after the silence and speak bench.
- **4, open loops: build after 3.** It reuses the note's delivery. Needs the spec `commitment` kind first (principle 3).
- **5, errands: defer.** Real value, but it needs pause, a runner and `PROJ-TOOLSTEP-01`. Owner decision Q10 keeps it local.
- **6 and 7: build.** Small, and they are what makes the rest feel like one assistant. Rule 14: voice is a per-request adapter, never prompt prose.
- **8: build the proof.** Sixty files of mail code have never met a real account. It needs the owner's sign-in, a true blocker.
- **9: skip the count, keep the client.** On merit a household needs a dozen connectors that work. Each is an outbound row under org `PRIVACY.md`.
- **11 and 12: skip.** Home is stricter: code decides, and an unattended run cannot write.
- **13: skip WhatsApp, Slack and Teams.** On merit they are where people already are. They carry a person's content through a third party, which the promise forbids. Bark on the household's own server fits.
- **15: covered.** The Skydive note owns it.
- **16: skip.** On merit checkout saves time. It needs a payment third party and an agent that spends; assistant layer `ERRAND-01` already stops at a cart link.
- **19: skip.** A brief starts tainted in its own conversation on purpose, so mail text never mixes into ordinary chat.

### Conflicts and conditions

None is dropped. Each needs the named answer before its item starts.

1. **Promise and chat rule 6a against merit, for the alert's words.** On merit the alert should carry the summary to the phone, as a dot does. Rule 6a keeps content out of anything but the person's own screen, and `briefReadonly.ts` says a brief never goes to Telegram. The design sends fixed words outside and keeps the summary on the hub. Decision 2 asks the owner.
2. **Chat rule 1.** Whether a message is worth an alert is a model's decision. No word list may judge a subject or body. Exact equality on typed header fields is not a word rule.
3. **C3 and org `SAFETY.md` against the code and Q2.** A role is a preset an admin may override. `BRIEF_ROLES` is a fixed adults-only list with no override, and Q2 gives a teen their own switch. PA3 moves the list to the role table. Q3 (no model-started message to a child) is an owner decision, reported here as narrower than C3 allows.
4. **Chat rule 13.** No alert ships to a person until a bench reports alert, digest and silent rates with at least 3 repeats.
5. **Org `PRIVACY.md`.** Polling adds a timed connection from the hub to the person's mail provider. It is opt-in, direct, with locally held credentials. `lib/accounts/privacyRows.ts` gains the row in the same commit.
6. **Platform principle 1 against the ask.** The request named a mail connector on the Stack. Home already holds the one mail implementation. Decision 3.

No conflict found with chat rules 0, 2, 5, 9, 11, S1 to S6, A1 to A6, E1 to E8 or C1, C2, C4 to C11.

## Proactive alerts

### How Dots does it

| Question | What the sources say |
|---|---|
| Trigger | "Proactive research": when the person is not working with it, the dot looks for ways to help. Scheduled runs are separate |
| What it watches | Connected apps. The launch page lists feedback, data, transcripts and chat reports. A personal mail account can be connected (help page). A dot can also have its own address that only the owner's registered addresses may task |
| What matters | It learns goals and preferences over time. No scoring is described |
| The alert | A message in ChatGPT, Slack or Teams. Updates appear in the conversation. Format is shown by example only |
| Limits | Read-only tools in this mode: no sending, no changes, no browser or computer control. Custom rules cannot loosen that |
| Controls | Choose the apps, pause the dot, review scheduled work in an activity view. No quiet hours are described. Business admins have no separate switch for it |
| Privacy | Runs on OpenAI's cloud computer. Models are not trained directly on proactive research; training use is a setting on personal plans. Retention is not stated |

Muse does the same in outline: it returns when something changed. Duet is the closest match to the owner's example: it polls connected accounts every few hours and admits it can misjudge urgency.

### What Home has

- **The connector.** `lib/accounts/`: IMAP, Microsoft Graph and Google, OAuth, a keystore, the read-only `mail` tool, send behind the brake.
- **A trigger.** `mailTrigger.ts` polls every 15 minutes, peeks headers only, skips mail that fails the auth check, starts at most 4 briefs an hour, stores only a cursor, logs counts only. It matches exact senders the person typed.
- **A summary.** `briefReadonly.ts` runs a turn that may only search and read, in its own conversation with both taint bits set, and sends one notification or none.
- **Delivery.** `lib/notifications.ts`: bell, Telegram, robot, per-type choices, quiet hours with held delivery. `BrowserAlerts.tsx` for browser alerts.
- **Missing.** A caller for any of it, a match on "a reply to mail I sent", a decision about worth, per-thread and per-sender mutes, and a settings screen.

### The Home version

Mail never leaves the hub. Five steps, each one plain code except the two marked as a model.

1. **Poll.** The scheduler calls `runScheduledMailTriggers` for each person who turned the feature on.
2. **Match.** The header peek gains `Message-ID`, `In-Reply-To`, `References` and `Auto-Submitted`. A new message matches when its `In-Reply-To` equals the id of a message in that person's Sent folder, found by a header search at poll time. Nothing is stored, so the "only the cursor" property holds. Bulk mail (`List-Id` present) and automatic replies (`Auto-Submitted` not `no`) are dropped by field equality.
3. **Decide (model).** The Stack's classify route (`CLASSIFY-ROUTE-01`, one more label set) answers `alert`, `digest` or `silent` for the message. `digest` waits for the morning note. If the route is down, the answer is `digest`: a failed tool never fails the feature (rule 6), and never guesses loud.
4. **Summarize (model).** The existing read-only brief turn for that one message. Two sentences and at most three items, in the brief's strict schema.
5. **Tell.** A new notification type, `mail.reply_arrived`, with fixed words that name no sender and no subject: "A reply came in to a message you sent." Its action opens the brief conversation, where the summary is written in the person's companion voice (rule 14). A robot speaks only the fixed line, only to the adult it identified, through the `ATTENTIVE-01` gate.

Controls, all per person and off until chosen: the feature switch, quiet hours (the existing ones), Mute this thread and Mute this sender on the brief, alert or digest as the default, and the existing hourly cap. A muted thread is stored as the root message id on the person's own trigger record.

Who may use it: whoever the role table allows to link mail, adults by default. A teen follows Q2 (their own switch, off until they turn it on) once conflict 3 is settled. A child receives no model-started message (Q3).

Example: Sage writes to the school office on Monday. On Tuesday a reply arrives. Within 15 minutes the bell shows the fixed line. Opening it shows, in Clover's voice, "The office confirmed the Thursday pickup and asks for a form by Wednesday," with one item: "Form due Wednesday."

## What the three notes of 2026-12-15 cover

| Note | Gaps it already covers |
|---|---|
| `code-web-parity-2026-12-15.md` | The question card an agent uses to ask (C2), read aloud (R1 to R4). Both are reused by rows 10 and 14 |
| `skydive-control-2026-12-15.md` | Row 15 (SC9, an agent drives the hosted browser), the approval card with exact detail (SC4), alerts that open the waiting card (SC8), the Activity tab for Code (SC6), Resume (SC7) |
| `agent-voice-companion-2026-12-15.md` | The Code agent's working habits and a typed voice block from the person's companion (AV1, AV4), the companion's name in the Code interface (AV6), the spoken voice in Code (AV5). It appeared while this note was being written and was read by its headings and items only. It does not cover Chat voice, a voice call or a spoken alert |

New here: rows 1 to 7, 13 and 17 outside Code. The spoken alert of step 5 reuses the voice note's rule that the companion supplies the voice and plain code supplies the words. None of the three notes touches a scheduled turn, mail, the morning note or open loops.

## Top gaps and work items

One worktree each. Every Home item ends with `bash scripts/verify.sh code|ui`, a preview at 1440 and 390 for UI, and `bash scripts/land.sh`. Spec items land in `commons` first.

**Gap 1, the scheduled turn (`SCHED-02`)**

- **ST1, spec record** (S, `commons/spec`). `ScheduledTask` gains `kind: turn` and `deliver_on`. Failing first: a schema test rejects a turn task without an owner person. Done: tag cut, Home pins it.
- **ST2, scheduler job `kind: turn`** (M, `home`; risky surface: it acts with no person present, so full `check.sh` and review at medium). Files: `lib/schedules/executor.ts`, `store.ts`, `guard.ts`. Failing first: a fake clock starts one turn as the person with the `background` surface; a write tool is refused by the allowlist; a restart mid-schedule fires once; a model without the background flag starts nothing and says so. Done: the test passes and `ACT-POLICY-ALLOWLIST-01` fixtures still pass.

**Gap 2, reply alerts**

- **PA1, the scheduler calls the trigger** (S, `home`; after ST2; first half of `HEARTBEAT-WIRE-01`). Files: `lib/accounts/scheduledJobsRegistry.ts`, `mailTrigger.ts`. Failing first: a fake clock at 15 minutes calls `runScheduledMailTriggers` once; with the feature off it is never called.
- **PA2, match a reply to my own mail** (M, `home`). Files: `mailHeaders.ts`, `mailTrigger.ts`, `imap.ts`, `graphMail.ts`, `google.ts` (the Sent lookup). Failing first: a header block whose `In-Reply-To` is in Sent starts a brief; an unknown id, a `List-Id` message, an automatic reply and a failed auth check each start none; the log entry holds counts only.
- **PA3, settings and mutes** (S spec, then M `home`). Files: `commons/spec` settings keys and the trigger record; Home `settings/`, `lib/accounts/mailRulesStore.ts`, `briefReadonly.ts` (roles from the role table). Failing first: a muted thread and a muted sender start nothing; an admin override admits a teen, and no override refuses one.
- **PA4, the worth decision** (M, `stack` then `home`; extends `CLASSIFY-ROUTE-01`). Failing first: with a fake route, `silent` sends no notification, `digest` queues for the note, a route error yields `digest`. Done: the bench of conflict 4 is run and its bar written down.
- **PA5, the notification** (S, `home`). Files: `lib/notificationTypes.ts`, `notificationCopy.ts`, `notificationCopyEs.ts`, `lib/accounts/privacyRows.ts`. Failing first: the text for a planted sender and subject contains neither; quiet hours hold it; Telegram is not attempted unless decision 2 says so.
- **PA6, the screen** (M, `home` frontend). The switch, alert or digest, and the muted list in the accounts settings area, kit parts as shipped. Failing first: a child sees no row (C10). Done: opened and judged at both widths.
- **PA7, live proof** (S; with `LIVE-ICLOUD-01`). Blocked on the owner's app password. Done: a real reply raises one alert and the marker file is written.

**Gap 3, the morning note (`HEARTBEAT-01`)**

- **MN1, the scheduler calls the brief** (S, `home`; after ST2; second half of `HEARTBEAT-WIRE-01`). Failing first: a fake clock at the chosen time runs one brief; `nothing_new` sends nothing.
- **MN2, the bench and the switch** (M, bench then `home`). Failing first: the bench reports silence on unchanged days. Done: `BRIEF_SCHEDULER_ENABLED` becomes a per-person setting, off by default.

**Gap 4, open loops (`OPENLOOP-01`)**

- **OL1, spec `commitment` memory kind** (S, `commons/spec`), then **OL2, the judge writes it and the note reads it** (M, `home`). Failing first: "I will call the dentist on Monday" yields one commitment with a date; the note offers one reminder for it and never repeats after a no.

**Gap 5, one assistant you named and can inspect**

- **AN1, `ASSIST-NAME-01`** (S, `home`). Failing first: the chosen name appears on the chat header and in a notification; a child gets no naming step.
- **ME1, `MEM-EDIT-01`** (M, `home`). Failing first: an edit supersedes the record and keeps its provenance.

Order: ST1, ST2; then PA1 to PA3 and MN1 in parallel; PA4, PA5, MN2; PA6; OL and AN last. PA7 when the owner signs in.

## Risks

- The 15-minute poll costs one connection per person per account. Graph and Google have push hooks that would need an inbound address, which Home does not expose. Polling stays.
- A Sent-folder header search is slow on some IMAP servers. PA2 measures it and falls back to the last 200 sent ids held in memory, never on disk.
- The worth decision may sit under the bar, as the widened assist tools did twice. If so, PA4 ships with `digest` as the only loud path and alerts stay off.
- No background turn has run on the household's model. ST2 is the first, and `MODEL-BG-SPEC-01` has no row.

## Decisions (owner answered 2026-12-15)

1. **Proactive slices move up now: ST, PA and MN only.** Scheduled turn, reply alerts and the morning note start beside the Code parity work. The rest stay parked.
2. **The summary may travel to the phone through Telegram.** The owner chose the summary text over fixed words. It is the one place mail-derived text leaves the home, through Telegram's servers, so it is a per-person opt-in with a plain line beside the switch saying so, off until the person turns it on. This is recorded as a named exception against the privacy promise and `docs/PRIVACY.md`, to be confirmed by the architect when the PA item is submitted. Without the switch the alert stays fixed words.
3. **Mail stays in Home, decided as the long-term answer.** Mail credentials, the keystore, the brakes and the per-person grants are household master data, and Home is the household's master (identity, people, credentials center). The Stack is the headless engine and only runs models. So the Stack gets the "is it worth an alert" decision and the summary model, and Home keeps mail. Moving it would put credentials in the engine and port about sixty files for no gain, and a second copy of the mail definition would break platform principle 1.
