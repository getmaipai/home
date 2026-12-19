---
title: "Codebase cleanup plan, December 2026"
type: reference
audience: developer
status: proposed
date: 2026-12-19
---

Five repos reviewed read-only on `origin/main`. The code is mostly reachable and typed. The main debts are a stale robot host fork that Home still ships, movement paths that skip the safety gate, repeated constants and helpers, and modules that only tests import.

## How the review was done and what it skipped

- **Commits read:** home `58652ba74`, stack `f0a46a25`, bot `846f85c`, stackchan `ecae3a083`, reachy-mini `eb86fc41`. Local checkouts are stale.
- **Method:** import-graph reachability from each entry point, then `git grep` for every dead-code claim. No repo has knip, ts-prune or vulture, and nothing was installed or run in a repo.
- **Evidence marks:** (V) means the cited line was read in the main pass. (R) means a helper reviewer reported it with a line and it was not re-read.
- **Not covered:**
  - Home route-by-route auth, safety gates, turn pipeline internals, `native/`, `shared/`, CSS, and unused exports inside live files.
  - Stack admin sign-in, sandbox, egress guard, Python workers.
  - Firmware C++ and patch contents.
  - Dashboard and pairing auth in both robot hosts.
  - commons `bot-host` itself.
  - Any performance profiling.
- **Not run:** no tests, `tsc` or lint ran.
- **Lanes:** pi-lane takes mechanical work while Codex credits are out. Sonnet takes judgment work.

## home

### Findings, ranked

1. **Stale robot host shipped by Home (V).** Home launches `bot/bin/maipai-bot-host` (`backend/src/lib/robotHost.ts:170`) from `getmaipai/bot` pinned at 0.2.104 since 2026-11-14 (`backend/src/lib/botReleasePin.json:3-4`, `backend/src/lib/updates.ts:44`). The live StackChan host is in the stackchan repo. See the bot section.
2. **Robot command wire has no single definition (V).**
   - Message shapes are declared in three places: `backend/src/lib/robotCommands.ts:36-50`, `backend/src/lib/duplexSession.ts:117-119`, `backend/src/lib/music/dialogueClips.ts:12`.
   - Two word matchers decide "look at me": `robotCommands.ts:79` and `duplexSession.ts:125`. The second names one robot ("reachy") in hub code and matches inside a sentence.
   - The shapes are absent from spec tag `spec-v0.1.573` and commons `origin/main`. reachy-mini parses them by string (`agent/home_client.py:1159-1226`). The stackchan host handles none of them.
3. **Test-only modules, about 3,500 lines (V).** No file in `backend/src` is unimported. These have no importer outside tests:
   - Contacts cluster, 1,488 lines, root `lib/accounts/contactsTool.ts`.
   - Files cluster, 658 lines: `filesRead.ts`, `googleDrive.ts`, `graphFiles.ts`, `fileSession.ts`, `fileExclusions.ts`.
   - Mail analysis, 587 lines, behind `MAIL_BACKGROUND_ENABLED = false` (`lib/accounts/mailAnalyzeTool.ts:28`).
   - `lib/mcp/connector.ts` with `nameMap.ts` and `schemaSanitiser.ts`, 247 lines.
   - Singles: `lib/calendar/ics.ts`, `lib/attentiveRanking.ts`, `lib/videos/minorClip.ts`, `lib/films/referenceSheet.ts`, `lib/choiceSettings.ts`, `lib/companionPersonalityDials.ts`, `lib/filter/index.ts`.
   - Open backlog items cover `lib/house/floor.ts` (HOUSE-FLOOR-01) and `lib/workspace/saveDecision.ts` (WORKSPACE-STORE-01).
   - Most are dated 2026-12-07 or later, so they may be parity work waiting for wiring.
4. **Frontend dead and test-only files.**
   - `frontend/src/lib/useFormat.ts` has no importer (V).
   - `shell/pages/PodcastSegmentsPage.tsx` has no importer (R).
   - Test-only (R): `lib/fitSummary.ts`, `lib/useFitPlan.ts`, `lib/fitPanel.ts`, `lib/modelLink.ts`, `lib/podcastSkipModel.ts`, `lib/voice/countryFlag.ts`, `lib/voicePackApi.ts`, `apps/chat/pianoRollModel.ts`, `apps/settings/RobotCards.tsx`, `apps/settings/RobotBody.tsx`, `shell/offlineActions.ts`.
5. **Clock bug (V).** `Math.round(seconds % 60)` shows 119.6 s as "1:60" at `frontend/src/shell/pages/MusicWorkspacePage.tsx:36`. The same code is at `shell/skip/AdDetailsSheet.tsx:64` and `apps/chat/MusicCardView.tsx:41` (R). About eight more minute-second formatters exist (R).
6. **Repeated ports and addresses (V).**
   - `lib/clonedVoices.ts:389` writes `8772`, though `lib/stack/link.ts:21` exports `REMOTE_VOICE_PORT`.
   - `lib/stackAdminLink.ts:9` redeclares 8770, though `lib/ports.ts:6` owns it.
   - `lib/stackEngine.ts:39` has a literal 8771.
   - `lib/failureCopy.ts:40-41` tells people to open `localhost:3000`, though the port is configurable.
7. **Copied helpers (V).** In `backend/src`: `sleep` is defined 10 times (for example `lib/videos/jobs.ts:728`, `lib/music/jobs.ts:161`), `isRecord` 4 times, `clamp` 5 times, and the inline error-to-message expression appears 143 times.
8. **Frontend seams (R).**
   - Raw `fetch` skips the `request()` client at `apps/chat/chatModelAdapter.ts:455,468,484`, `shell/musicDj.ts:49,62` and four more files.
   - The `["people"]` query key is hand-written 24 times.
   - The frontend imports backend source (`lib/api.ts:113`).
9. **Readability (V).**
   - 5,661 backend lines are over 200 characters and 47 are over 1,000 (`routes/companions.ts:827` is 2,267). No formatter is configured.
   - Largest files: `lib/conversationHistory.ts` 3,787 lines, `lib/packageHost.ts` 3,129, `frontend/src/lib/api.ts` 2,271, `shell/pages/ChatPage.tsx` 2,002.
   - Type escapes in `backend/src`: 102 `any`, 163 `as unknown as`.
10. **Security and performance.** No defect found in the sample. Routes are lazy and timeouts are common (94 `AbortSignal.timeout` uses).

### Work orders

| ID | Work | Proof check | Size, lane | Depends, risk |
|---|---|---|---|---|
| H1 | Delete `useFormat.ts` | grep stays empty; `cd frontend && bun run lint` | S, pi-lane | none, safe-mechanical |
| H2 | Write a one-line verdict (wire, keep or delete) for each test-only module against `docs/BACKLOG.md` | verdict list reviewed | S, Sonnet | Jesse item 2, judgment |
| H3 | Delete the modules H2 marks dead, with their tests, one cluster per commit | `tsc --noEmit`, `bun test`, `bun run lint:i18n` | M, pi-lane | H2, safe-mechanical |
| H4 | One `formatClock` in `frontend/src/lib/format.ts`; replace the copies | failing-first test: 119.6 gives "2:00"; `bun test` | S, pi-lane | none, safe (three sites change output) |
| H5 | Use `ports.ts` and `REMOTE_VOICE_PORT` in the four files of finding 6 | `tsc`; a test that greps `backend/src` for stray 8770, 8771, 8772 | S, pi-lane | none, safe-mechanical |
| H6 | Add `lib/util` exports for `sleep`, `isRecord`, `clamp`, `errorMessage`; replace by folder | `tsc`, `bash scripts/test-changed.sh` | M, pi-lane | none, safe-mechanical |
| H7 | Robot command record in `commons/spec`; then one builder and one matcher in the hub using `nameVariants` | failing-first test: a robot with another name gets "over here"; duplex tests | L, Sonnet | spec tag, architect verdict; risky |
| H8 | Blob and form variants on `request()`; move the raw `fetch` sites | failing-first test: a revoked device on a blob fetch signs out | M, Sonnet | none, risky |
| H9 | `queryKeys` module and `usePeople()` | `bun run lint`, `bun test` | M, pi-lane | none, safe-mechanical |
| H10 | Add a formatter and reflow | `tsc`, full suite, no logic diff | L, pi-lane | a quiet `main`, risky for merges |
| H11 | Split `api.ts` by domain; move `useChatRuntime` into `apps/chat/` | `bun run lint`, `lint:ui-rules`, chat tests | L, Sonnet | H10; `RULES.md` governs chat; risky |

## stack

### Findings, ranked

1. **Body limit (V).** Every route accepts about 2.06 GB (`backend/src/daemon.ts:81`). `routes/audioEnhance.ts:21-24` buffers the whole body before its 20 MB check.
2. **Dead code.**
   - `guardedFetch` (`backend/src/lib/requestGuard.ts:61`) has no caller (V).
   - 78 exports appear only at their declaration (R), such as `lib/download.ts:14 sweepPartialDownloads` and `service/launchd.ts:88 restartLaunchdService`.
   - `backend/scripts/engine-verify.ts` and `memory-probe.ts` have no reference (R); they may be run by hand.
3. **Repeated values.**
   - Port 8770 is written in five files (`daemon.ts:84` V; `lib/adminAccess.ts:38`, `settings.ts:132`, `mcp/browserMcp.ts:10`, `scripts/stack-modes.ts:9` R).
   - The container binary path is written seven times (`lib/sandbox.ts:80,182,197` and four browser files, R).
   - `GB` is declared 20 times with two meanings (`lib/choices.ts:47`, `lib/governor.ts:11`, R).
   - `packs/h3/h3Pin.ts:11` reimplements `sha256OfFile` (R).
   - The error-message expression appears on 134 lines (R).
4. **Worker environment seam (R).** Python workers repeat offline flags with different sets. `look/look.ts:263` lacks `TRANSFORMERS_OFFLINE`, which matters for the nothing-leaves-home promise.
5. **Readability (R).** `lib/supervisor.ts` is 3,096 lines and `lib/governor.ts` 1,654. `media/jobs.ts:806 runEdit` is about 293 lines.

### Work orders

| ID | Work | Proof check | Size, lane | Depends, risk |
|---|---|---|---|---|
| S1 | Delete `guardedFetch` and its stale header comment | `bunx tsc --noEmit`, `bun test` | S, pi-lane | none, safe-mechanical |
| S2 | Check whether partial downloads are ever swept; wire `sweepPartialDownloads` or delete it | failing-first test if a partial file survives a restart | S, Sonnet | none, judgment |
| S3 | Delete the remaining single-reference exports in batches of about ten | `tsc`, `bun test --timeout 20000` | M, pi-lane | S2, safe-mechanical |
| S4 | `stackPort()`, `containerBin()`, `GB` and `GiB`, reuse `sha256OfFile` | `tsc`, `bun test` | S, pi-lane | none, safe-mechanical |
| S5 | Per-route body limit that rejects before buffering | failing-first test: a 21 MB audio post gets 413 early | M, Sonnet | none, risky |
| S6 | `offlineWorkerEnv()` used by every worker launch | failing-first test: every worker env carries the offline flags | M, Sonnet | none, risky |
| S7 | `errorMessage(e)` helper | `tsc`, `bun test` | M, pi-lane | none, safe-mechanical |
| S8 | Split `supervisor.ts` by job | full `scripts/check.sh` | L, Sonnet | S3, risky |

## bot

### Findings, ranked

1. **A superseded fork that still ships (V, R).**
   - `scripts/build-hub-bundle.sh` and `scripts/cut-release.sh` exist only here, and Home downloads that bundle.
   - Under `body/maipai_body/bodies/stackchan/`, 155 files match stackchan byte for byte and 82 have diverged (R).
   - 111 Python files have a same-path twin in commons `bot-host` (R), and `bot-host/MOVED.txt` (V) tells bots to delete their copies.
   - The last commit is 2026-11-17, so a fix landed in stackchan does not reach the host the hub runs.
2. **Dead code (R).** `speech/sherpa_engines.py:68,90,120` classes have no user. `speech/voice_server.py` and `speech/voices.py` are test-only.
3. **Movement bypasses (R).** Dances and the music bob skip `robot.head` (`bodies/stackchan/companion.py:115,120`, `music_dance_wiring.py:128,135`).
4. **Security (R).** `dashboard/server.py:142` motion posts need no sign-in when `--host` exposes them. `measure/wifi_cycle.py:19` uses `shell=True`.
5. **Readability (R).** `app.py` is 3,933 lines.

Fix none of findings 2 to 5 here if the fork is retired.

### Work orders

| ID | Work | Proof check | Size, lane | Depends, risk |
|---|---|---|---|---|
| B1 | Move the hub bundle build and release cut into stackchan (`host/maipai_body/hub_host.py` exists there) | `bash scripts/verify.sh host`; the bundle starts and its voice port answers | M, Sonnet | Jesse item 1, risky |
| B2 | Point Home at the new bundle source (`botReleasePin.json`, `updates.ts:44`, `scripts/pin.sh:140`) | `scripts/pin.test.ts`; boot the robot sidecar on the dev hub | S, Sonnet | B1, risky |
| B3 | Archive `bot` after one release cycle on the new source | Home updates check passes with no `getmaipai/bot` reference | S, Sonnet | B2, irreversible, needs Jesse |

## stackchan

### Findings, ranked

1. **Movement skips the gate.** The seam is `_HeadAdapter.command` plus `HeadMotionGate.guard`.
   - `host/maipai_body/unit_remote.py:132` calls `self.robot.set_head_angles` directly (V).
   - The `hold` verb at `bodies/stackchan/adapter.py:85-88` commands the servo with no fallen check (V).
   - Dances start outside the gate at `unit_remote.py:337`, `shortcuts.py:329`, `bodies/stackchan/companion.py:133`, `music_dance_wiring.py:185`, `command_bus.py:71` (R).
   - Only firmware protects these paths.
2. **Dead or misleading code.**
   - `head_gate.py:144 manual()` is called only by tests (V for the definition, R for callers).
   - `unit_remote.py:266` falls back to a tool no firmware patch defines (R).
   - Test-only: `bodies/stackchan/speaker_gaze.py`, `presence/auto_dance.py`, `virtual_robot.py`, `picture_look_pack.py` (R).
   - Ten scripts under `scripts/virtual-unit/` and `tools/` have no reference (R); they may be run by hand.
3. **Tracked run files (V).** 13 files under `.runs/` are tracked though `.gitignore:1` ignores the folder.
4. **Private access (R).** `app.py` calls `robot._driver("head")` nine times (`app.py:478,1869,2067,2168`).
5. **Repeated values (R).** Port 8765 at `app.py:4491` and `bodies/stackchan/xiaozhi/server.py:525`, though `host_address.py:20` defines it.
6. **Security (R).** `bench.py:323` GET routes ignore the token.
7. **Duplication (R).** The old patch series under `bodies/stackchan/firmware/patches/` (130 files) sits beside `firmware/patches/`. `boundary-debt.txt` holds 43 entries and `shared-code-allow.txt` 33.
8. **Readability (R).** `app.py` is 6,124 lines; `_wire_hub_services` is 510.

### Work orders

| ID | Work | Proof check | Size, lane | Depends, risk |
|---|---|---|---|---|
| C1 | Untrack `.runs/*.result.md` | `git ls-files .runs` is empty; `scripts/check.sh` | S, pi-lane | none, safe-mechanical |
| C2 | Route remote head moves and `hold` through the gate; use or delete `manual()` | failing-first cases in `host/tests/test_stackchan_fallen_no_motion.py` and `test_head_choke_point.py` | M, Sonnet | none, risky |
| C3 | One `start_dance` seam with the same refusal | failing-first test: a fallen unit refuses a dance from each caller | M, Sonnet | C2, risky |
| C4 | Remove the undefined speak fallback; verdict on the four test-only modules and ten scripts | `verify.sh host`, `test-all.sh` | S, Sonnet | none, judgment |
| C5 | Public device-call accessor replacing `_driver` reach-ins; one port constant | `verify.sh host` | M, pi-lane | none, safe-mechanical |
| C6 | Token on bench GET routes | failing-first test: GET `/api/log` without a token is refused off loopback | S, pi-lane | none, risky |
| C7 | Retire the old patch series once `release.sh:59` reads `firmware/patches/` | `verify.sh fw` | L, Sonnet | none, risky |
| C8 | Split `app.py` wiring by service | `test-all.sh` | L, Sonnet | C2, C3, C5; risky |

## reachy-mini

### Findings, ranked

1. **Security (V).** `agent/agent_api.py:86-87` reads the body before the address check. A negative `Content-Length` becomes an unbounded read on a port bound to all interfaces.
2. **Movement has three seams, not one (R).** `HeadController`, `motion_gate.Gate` and `cap_set_target` each gate part of the motion. Bypasses:
   - Speech wobble, `agent/home_body.py:1088-1093`.
   - Vendor breathing, `home_body.py:1101`.
   - Daemon head tracking, `home_body.py:1105`.
   - `_hold_neutral` at `host/maipai_body/app.py:1081` moves the raw client before `MotorGate` exists.
3. **Clap versus voice (R).** Both use `send_turn`, but the clap skips `vet_voice_turn` and `turn_allowed` (`agent/home_client.py:327,379,442`), so a bang can pull the head off a held face.
4. **Dead code.**
   - `agent/motion_gate.py:23 SCAN_DEG_PER_S = 75.0` is unused; the real value is 25 at `agent/home_body.py:57` (V).
   - `agent/discovery.py:78 send_announcement` has no production caller (R).
   - 13 test-only modules sit under `host/maipai_body/bodies/reachy_mini/` (R).
5. **Repeated values (R).**
   - The daemon URL is defined in four files; `home_survey.py:22` ignores the override.
   - Turn duration math at `home_body.py:1241` repeats `motion_gate.py:25-26`.
   - The speed ceiling is in both `motion_gate.py` and `governed_daemon.py`.
   - The hub caps turns at 30 degrees a second (`robotCommands.ts:30`), the robot at 60.
6. **Stale comment (R).** `agent/install.sh:19` names an old `bot-host` version.
7. **Readability (R).** `agent_service.py` is 2,125 lines. `home_body.main` is 403. Lint covers `host/` only.

### Work orders

| ID | Work | Proof check | Size, lane | Depends, risk |
|---|---|---|---|---|
| R1 | Reject negative or oversized lengths, check the address first, set a socket timeout | failing-first test with `Content-Length: -1`; `verify.sh agent` | S, pi-lane | none, safe |
| R2 | Delete the unused constant, fix the docstring and the install comment | `verify.sh agent` | S, pi-lane | none, safe-mechanical |
| R3 | One daemon address module; import limits and speeds from `motion_gate` | `verify.sh agent`; `test_calm_motion.py` | S, pi-lane | none, safe-mechanical |
| R4 | Build `MotorGate` before `_hold_neutral` | failing-first test: startup hold is refused while handled | M, Sonnet | none, risky |
| R5 | Give the clap its own hold rule | failing-first test: a clap during a held face does not turn | S, Sonnet | Jesse item 3, risky |
| R6 | Verdict on the 13 test-only modules and `send_announcement` | verdict list; then `verify.sh host` | M, Sonnet | none, judgment |
| R7 | Extend lint to `agent/`; split the two long `main` functions | `verify.sh agent` | L, Sonnet | R3, risky |

## What needs Jesse

1. **Retire the bot repo.** Moving the hub robot bundle to stackchan changes which repo the hub downloads from, and archiving `bot` is not reversible in practice. B1 to B3 wait on a yes.
2. **Parked account features.** Contacts cleanup, cloud file reading and background mail analysis are built and tested but unwired, with mail analysis switched off in code. Say which are coming, so H2 keeps those and deletes the rest.
3. **Clap behavior.** Should a loud sound be allowed to turn the robot away from a face it is holding? R5 assumes no.

The single robot command record (H7) goes to the architect, since it touches a spec record and a word matcher. It needs no rule change as far as this review read.
