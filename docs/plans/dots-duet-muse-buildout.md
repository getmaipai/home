# Dots, Duet and Muse build-out: what Home has, what is missing, what to build next (design plan, 2026-12-18)

Home already has most of the agent shape on main: scheduled turns, reply alerts, errands, brakes, undo, a hosted browser. The gap is proof on the live hub. Build proof first, then deliverables, a sensitive-data guard, phone-side approvals and a local two-way channel.

Page type: design plan (a working record, never published). Audience: developer. Status (2026-12-19): built on main: 2, 6 to 17 and 20 (16 is a measurement only). Blocked on Jesse: 1, 3, 4, 5 and 18. Not started: 19. Nothing here is shipped to the live hub by this status. Review by Fable (read-only), 2026-12-18.

Read against `3ddb85354` on 2026-12-18. Statuses come from `docs/plans/parity-scorecard.md`, plus file and header reads in `backend/src`. No test was run and no screen was opened for this note. New file names below are proposals.

## Supersedes

Nothing. It extends `parity-scorecard.md`, `muse-duet-gap-2026-12-15.md` and `build-order-2026-12-15.md`. Their verdicts and gates stand.

## Marketing against real capability

| Claim | Real or marketing | Home's position |
|---|---|---|
| Works while your devices are closed, on a cloud VM | Real. It is the core of all three | Equal by design: the hub is always on. Unattended runs are read-only and wait on the model's `background_turns` flag |
| 4,000+ plugins, 6,000 connectors | Marketing count. A household uses about a dozen | MCP client exists; one service (Uptime Kuma) is proven |
| Long-term memory across threads | Real | On the live hub: see, edit, forget, export. Per companion since `48dd4ea1e` |
| Approval before money, messages, account changes, deletes | Real | On the live hub (`toolBrake.ts`, taint, undo). Stricter: code decides, not a model |
| Sentinel security agent (Muse) | Mostly branding for an egress filter | Covered by the brake, taint bits, background allowlist and the Stack's egress routes |
| Classifier refuses card numbers and government IDs (Duet) | Real, narrow | Missing. Only credential shapes are caught (`codingRedact.ts`) |
| Watch or take over the cloud browser | Real | Live for owner and admin; agent driving is on main |
| Outbound phone calls, 10 or 20 a day (Muse) | Real, quota-limited | Missing. `IncomingCall.tsx` rings inside Home only |
| Idle proactive research (Dots) | Real but read-only; vendors say timing is still tuned | Missing on purpose so far |
| Context carries from ChatGPT into Slack | Real | Telegram inbound is on main with no tools and no memory, by design |
| Make tab of deliverables (Duet) | Real | Partly: versioned artifacts exist inside Chat only |
| Pricing tiers | Not a capability | Home's cost is the hardware |

## Each ability against Home

Proven means a person saw it work on the live hub. By that bar almost nothing here is proven: the scorecard's "Seen" column says "no" on most live rows.

| Ability | Who | Status | Basis |
|---|---|---|---|
| Background multi-step work | D O M | Partly | Errands, scheduled turns and price watch on main; no live run watched |
| Daily briefing from mail and calendar | D | Partly | `morningNote.ts` on main, dark until the model flag; fix not on the live hub |
| Briefing with drafted replies | D | Missing | The `mail` tool has `draft`; the brief is read-only and offers none |
| Reply alerts and summaries | O D | Partly | Live, never tried on a real account |
| Mail, calendar, contacts connectors | D O M | Blocked on Jesse | About sixty files, no real account ever linked (`LIVE-ICLOUD-01`) |
| Business connectors (QuickBooks, Stripe, Gusto, HubSpot, Docusign, Shopify, Klaviyo, Meta Ads) | D M | Not planned | Business tools, not household ones |
| Household service connectors | D O M | Partly | `AGENT-SVC-01`: one service |
| Approval gates, undo, rules | D O M | Partly | Live; non-admin adults cannot open the browser viewer to approve |
| Sensitive-data refusal | D | Missing | No card or ID detector; `CAP-06` (`redact_pii`) is open |
| Cloud browser, watch or take over | D O M | Partly | Scorecard rows 36 and 37 |
| Password manager sign-in | D | Missing | The agent hands every password field to the person (SC9 note) |
| Computer use on a Mac or laptop | D O | Partly, blocked on hardware | Rule D1 helper on main, never run on a real screen |
| Scheduled coding, Codex handoff | D O | Partly | Chat `code` tool exists; a start needs the person's tap (rule 1, third amendment) |
| Deliverables in one tab | D | Partly | `lib/artifacts.ts`, `write_document`; no list outside Chat found |
| Long-document comparison | D | Measured | `two-doc-compare-01` (2026-12-19, household model): a 40-page pair with 10 planted differences, 3 repeats, found 10 of 10 each, invented 0; the bar (8 found, at most 1 invented) is met, so no sectioned comparison is built. Not measured: scanned or table-heavy pages |
| Topic channels sharing one memory | D | Partly | Projects have instructions, a memory mode and a share list; tasks and alerts cannot deliver into one |
| Slack, Teams, WhatsApp, iMessage | O M | Not planned | Family content through a third party |
| Message it like a contact | M | Partly | Telegram in and out on main, never tried with a real bot |
| Outbound phone calls | M | Missing | See slice 10 and the do not build list |
| Goals into plans (meals, travel, forms) | M | Partly | Errands look up, compare, ask, finish; no preset goals |
| Follow up on what you said | M O | Missing | `OPENLOOP-01` not started |
| Idle proactive research | O | Missing | No design |
| Team workflows | O | Not planned | Shared projects cover the household case |

## Gaps the scorecard misses

1. **Multi-channel messaging.** Row 23 says "not planned" and stops. It offers no local two-way channel. A household Matrix server would give Slack-style rooms with nothing leaving the home.
2. **Outbound phone calls.** Row 24 files "Home rings in the app" under "call it, or have it call you". Muse calling a business has no row.
3. **Scheduled deliverables tab.** No row. Row 15 covers "a result alert" only.
4. **Topic channels sharing memory.** Row 7 rejects one single thread but never scores channels. Per-companion memory now splits recall between companions, which is the opposite of Duet's shared memory and should be stated.
5. **Sensitive-data classifier.** Row 33 says the guard "works on live hub". The guard covers taint and credentials, not card numbers or IDs.
6. **Approval gates.** Row 29 is scored live with Seen "no". No row covers approving away from the hub, or the non-admin adult.
7. **Watch-or-take-over browser.** Rows 36 and 37 exist; `HOME-BROWSER-05` (tell the person a session needs them) is absent from the scorecard.
8. **Drafted replies, long documents, preset goals, password sign-in.** No rows.
9. **Backlog drift.** `SCHED-02`, `HEARTBEAT-01`, `ERRAND-01`, `PRICEWATCH-01` and `ACTIVITY-01` are unticked in `docs/BACKLOG.md` while the scorecard says on main. `GATEWAY-01` has no row (`INBOUND-TELEGRAM-01` carries it).

## Rule and promise checks

- **Rule 1 (the model decides).** The sensitive-data guard is a checksum at an outbound seam, in the class of the existing "credential catch". It never decides a search or a tool. It still needs the architect's verdict, and it must be the one `redact_pii` definition `CAP-06` names (principle 4).
- **Rule 1, third amendment.** A scheduled coding start conflicts with "start needs that person's tap". NEEDS-RULE-CHANGE; only Jesse changes it.
- **Rule 6a.** Deliverable lists, waiting reasons and channel logs show text only to the person. Admin views get counts.
- **Rule 13.** Document comparison, preset tasks and open loops each ship behind a bench with at least 3 repeats.
- **Rule 0, C3, Q3.** Every slice below is adults by default. No model-started message goes to a child.
- **Local-only promise.** Telegram is the one recorded exception (owner decision 2, per-person opt-in). No slice here adds a second third-party content path. Matrix runs on the household's own server.
- **Unattended runs stay read-only.** Drafting a reply happens on the person's tap, never in the unattended brief.

## Ranked build plan

Each slice: one worktree, one failing-first test, `bash scripts/verify.sh code|ui`, a preview at 1440 and 390 for UI, then `bash scripts/land.sh`. LC is the local coder; SN is a Sonnet session. Risky means full `check.sh` plus `code-review` at medium.

### Tier 1: proof Jesse can see (little or no new code)

| # | Slice | Acceptance check that fails today | Depends on | Needs Jesse |
|---|---|---|---|---|
| 1 | Ship main to the live hub (morning-note fix, mute, coding question tool) | `bash scripts/where.sh <main sha>` does not report the live hub | none | His word to ship |
| 2 | Measure `background_turns` on the household model and write the `MODEL-BG-SPEC-01` row | The model record lacks the flag; `morningNote.ts` runs nothing | 1 | none |
| 3 | Real mail account proof (`LIVE-ICLOUD-01`, PA7) | No marker file; no real reply has raised an alert | 1 | A mail app password, typed by him |
| 4 | Real Telegram bot try, out and in (rows 9, 22) | No live message seen | 1, 3 | The household bot token and his phone |
| 5 | Watch one scheduled task, one errand and one price watch on the live hub; fill the "Seen" column | Scorecard "Seen" says "no" | 1, 2 | none |

### Tier 2: new and visible

| # | Slice | Files (about) | Acceptance check that fails today | Depends on | Who |
|---|---|---|---|---|---|
| 6 | **Made for you, backend.** A scheduled task or errand result is saved as an artifact that names its origin; `GET /api/artifacts` lists a person's own, newest first. Spec first if the artifact record has no origin field | `commons/spec` artifact schema, `lib/artifacts.ts`, `routes/artifacts.ts`, `lib/schedules/backgroundTurns.ts` | `backend/tests/artifactsList.test.ts` NEW: a finished scheduled turn yields one listed artifact; another person's is absent | 2 | SN |
| 7 | **Made for you, screen.** One page of deliverables with origin, date and Open; a link from the Tasks screen | `frontend/src/shell/pages/MadePage.tsx` NEW, `Routes.tsx`, `lib/api.ts`, test | `frontend/src/shell/pages/MadePage.test.tsx` NEW; a child sees no entry | 6 | SN |
| 8 | **Preset tasks.** Five starter tasks on the Tasks screen (weekly meal plan, bills due, school mail digest, trip checklist, weekend ideas), each an editable scheduled turn | `frontend/src/apps/reminders/RemindersPage.tsx`, a presets file NEW, test | `taskPresets.test.tsx` NEW: choosing one fills the form; nothing is saved until Save | none | LC |
| 9 | **Draft a reply from the note.** A brief item that needs an answer shows "Draft a reply"; the tap starts an attended turn that saves a draft behind the approval card | `briefReadonly.ts` (item flag), `replySummary.ts`, a Chat tool UI, test | `backend/tests/briefDraftOffer.test.ts` NEW: the item carries the flag; an unattended run still refuses `draft` | 3 | SN, risky |
| 10 | **Call sheet.** An errand that ends in a phone call finishes with the number, opening hours, a short script and a tap-to-dial link, plus a box to record the outcome | `lib/errands/errand.ts`, the errands screen, test | `backend/tests/errandCallSheet.test.ts` NEW: the finish step holds number and script; no dial happens from the hub | none | LC |
| 11 | **Browser viewer for the session's own adult.** A non-admin adult opens and approves their own agent session, never another person's | `routes/browserStack.ts`, `BrowserPage.tsx`, test | `backend/tests/browserOwnSession.test.ts` NEW: own session 200, another's 403 (today both 403) | SC9 verdict | SN, risky |
| 12 | **"Needs you" alert for a held browser or errand step** (`HOME-BROWSER-05`): fixed words, a link that carries ids only | `notificationTypes.ts`, both copy files, test | `backend/tests/browserNeedsYou.test.ts` NEW: planted page title and address appear in neither text | 11 | LC |
| 13 | **Deliver into a project.** A task or errand can name one of the person's projects; its result and alerts land there, and the project page lists them | `lib/chatFolders.ts`, `turnSchedules.ts`, `ProjectsPage.tsx`, test | `backend/tests/projectDelivery.test.ts` NEW: the result conversation carries the folder id; a folder the person cannot edit is refused | 6 | SN |

### Tier 3: safety and plumbing

| # | Slice | Acceptance check that fails today | Depends on | Who |
|---|---|---|---|---|
| 14 | **Sensitive-data detector.** `findSensitive(text)` returns kinds and counts (payment card by checksum, bank and ID shapes), as the `redact_pii` definition of `CAP-06` | `backend/tests/sensitiveShapes.test.ts` NEW: a valid test card number is found, a 16-digit order number is not | Architect verdict | LC |
| 15 | **Guard at outbound seams.** A model-proposed mail send or draft, browser typing, Telegram summary or gateway reply that carries a hit is held with an approval card naming the kind; on a tainted turn it is refused | `backend/tests/sensitiveOutbound.test.ts` NEW, plus rows in `AGENT-ACTION-BENCH-01` | 14 | SN, risky |
| 16 | **Two-document bench.** A 40-page fixture pair with 10 planted differences; report found, missed and invented, 3 repeats. Build sectioned comparison only if it misses the bar | The bench file does not exist | none | SN, bench lane |
| 17 | **Open loops** (OL1 spec `commitment` kind, then OL2) | Per the gap note | 2, 3 | SN |
| 18 | **Bark channel** (`NOTIFY-BARK-01`) | `backend/tests/barkChannel.test.ts` NEW | A Bark server | LC |
| 19 | **Inbound channel seam, then Matrix.** Telegram's receiver behind one channel interface; a Matrix adapter for the household's own homeserver, where replies may use memory because nothing leaves the home | `backend/tests/inboundChannels.test.ts` NEW: both adapters pass the same pairing and default-deny cases | 4; design note and architect verdict; a `privacyRows.ts` row | SN, risky |
| 20 | **Two more household services** on the `AGENT-SVC-01` pattern (candidates: Paperless-ngx for documents, Mealie for meal plans, Actual Budget read-only) | One connector test each, NEW | none | LC each |

Order: 1 to 5 first. Then 8, 10 and 14 in parallel (no shared files), 6 and 7, 11 and 12, 9, 13, 15. Slices 16 to 20 fill free slots.

### Build status (2026-12-19, from `git log origin/main`; what was opened on a dev hub is in [parity-scorecard.md](parity-scorecard.md))

| Slice | State | Evidence |
|---|---|---|
| 2 | Done | The household model's measured line in `MEASURED_UNATTENDED` now carries the unattended-run and morning-note bench numbers (`4245f24f9`). No `background_turns` field exists in the spec, so none was added |
| 6 | Done on main | `49578cb07`, schema version `c92fd7159`; `backend/tests/artifactsList.test.ts` |
| 7 | Done on main, seen | `dc30dfc40`; `MadePage.test.tsx`; opened with two seeded items at desktop and 390 |
| 9 | Done on main, seen | Backend flag `beff168d6`, tap UI `14c9e610a`; `briefDraftOffer.test.ts` and `activityFeed.test.ts`; landed with the plain lander, no medium review run; button tapped on a dev hub |
| 10, 11, 12, 14, 15 | Built by other sessions, on main | `06f472502` (call sheet), `953117a9e` (browser viewer and needs-you alert), `2b07165ff` (findSensitive), `64c528abf` (outbound guard) |
| 13 | Done on main | `62d00232b`; `backend/tests/projectDelivery.test.ts` |
| 16 | Measured, bar met | `92fe85865`: 40 pages, 10 planted differences, 3 repeats, found 10 of 10, invented 0. No sectioned comparison built |
| 17 | Done on main | OL1 as before; OL2 `d37b1da24`, `backend/tests/openLoops.test.ts`. The commitment call measured 100 percent precision, recall and due phrase on 30 sentences over 3 repeats (`16167e6f6`); the memory judge's own extraction bar (JUDGE-QUALITY-01) is unchanged and was not re-measured |
| 18 | Blocked | Needs a Bark server (Jesse) |
| 19 | Not started | Needs a design note and an architect verdict first |
| 20 | Done on main | Tools `0af0ac274`, Connections entry `0808ec2c1`; both added and tested against a local stub on a dev hub |
| 1, 3, 4, 5 | Need Jesse | A ship word, a mail app password, a Telegram bot, a watched run |

### What needs Jesse, in one place

- His word to ship (1); a mail app password (3); the Telegram bot and his phone (4).
- A second computer and a person at its screen for desktop control and "run on another computer".
- Which household services he runs (20), and whether a Matrix or Bark server may be added to the homelab (18, 19).
- A rule change, if he wants scheduled coding starts (rule 1, third amendment).
- A decision on password sign-in by the hub: the keystore fills the field after his approval and the model never sees the value. It is a credentials surface and needs `CREDENTIALS.md` and an architect verdict first.

## Do not build

- **WhatsApp, Slack, Teams, iMessage or RCS channels.** Family content would pass through a third party. Slice 19 is the local answer.
- **Autonomous outbound phone calls.** They need a paid carrier account, put a synthetic voice on a call with a stranger, and bring disclosure and recording-consent duties. Slice 10 keeps the person as the caller.
- **Shopping and payment by the agent.** Already ruled out; errands stop at a cart link.
- **A connector count, or business suites** (QuickBooks, Stripe, Gusto, HubSpot, Docusign, Shopify, Klaviyo, Meta Ads, Instagram, Facebook Pages). No household use; each is an outbound row.
- **A second model as a security agent.** Code-enforced brakes are testable and stricter. A model guard adds cost and a new failure mode.
- **Autonomous idle research.** It competes with the household for the GPU and produces unasked noise. Preset scheduled tasks (slice 8) give the useful part on the person's terms.
- **One single ongoing thread.** Alerts keep their own tainted chat so mail text never mixes into ordinary chat.
- **A cloud VM or any hosted model.** Owner decisions Q7 and Q10.
- **Approving actions from Telegram.** An approval is a credential-grade act and stays on the hub's own screens.
- **Training and ads switches.** Nothing leaves the home, so there is nothing to switch.
