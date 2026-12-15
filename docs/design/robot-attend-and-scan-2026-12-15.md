---
title: "Robot attends to sounds and scans the room (design, 2026-12-15)"
type: reference
audience: developer
---
The robot should turn toward sounds that matter and scan the room, not face a corner. Home ranks the Stack's 12 sound classes and decides; the robot only moves and sends facts. Safety sounds are alert-only. Owner decisions are in section 7; rule A5 (section 8) is drafted and nothing is built.

Design note, never published. Status: decided by the owner 2026-12-15 (relayed by the coordinator session), rule A5 pending his commit.

## 1. Sounds and what each one does

The Stack's `POST /v1/audio/events` (at most 4 s of mono audio, kept only in memory, threshold 0.5, not yet benched: `SCENE-SOUND-BENCH-01`) returns one of 12 classes. Home's `hearStack.ts` calls it today. The chip's direction reading says where the sound came from.

| Priority | Classes | Robot does | Home does |
|---|---|---|---|
| 1 Safety | smoke_alarm, siren, glass_breaking, shouting | Look toward the sound, hold 5 s | Notify owners only: "Something may be wrong, check the room." No claim about fire. Uses the existing hint path (`house.sound_event`), never the safety-alarm path |
| 2 People | speech (voice activity), own name, doorbell, door_knock | Turn toward it, stop on a face (doorbell and knock: one slow look, no spoken line) | Existing speak gate decides whether to answer |
| 3 Care | baby_crying | Look toward it | Notify owners only |
| 4 Pets | dog_barking, cat | Look once, no notice | Nothing kept (rule A1: no class on disk) |
| 5 Other | appliance_beep, water_running, music_tv | Ignore | music_tv also marks the direction as a loudspeaker (feeds [hear-over-media](hear-over-media-2026-12-15.md)) |

A higher priority interrupts a lower one. One look per class per direction per 15 s, so a barking dog does not swing the head all afternoon.

## 2. The scan

When nothing holds attention the robot may look around: a slow, eased sweep of body and head across the room, and a stop when a face is found (the existing `search` finds faces).
- Speed comes from the motion gate (the handling-watch and head limits already in `spark/`), never faster than it allows.
- At most once per 15 s. Never while a speaker, the chat app or a call is active, never while the robot is held or lying down.
- Idle recenter: after 20 s with no sound and no face, the head returns to center and stays.
- The scan is Home's decision ("scan now", with a bounded path); the robot runs it and reports faces and bearings. It decides nothing itself.

## 3. Layers

1. **Stack models:** sound tagging (installed), voice activity, vision tags. They return facts and keep nothing.
2. **Home:** ranks the facts in the table above, applies the household's rules (quiet hours, who may be notified, child and guest gates), and sends a short command: `look_at(bearing, hold_s)`, `scan(path)`, `recenter`.
3. **Robot:** moves within its own safety limits and sends facts: bearing, faces, `source_evidence`. No sound classification of its own, no stored audio.

## 4. Fire, smoke and safety

- Wording is fixed: "Something may be wrong, check." Never "fire detected" or "safe". The home's smoke alarm remains the detector; the robot is a second pair of ears, not a safety device. The note says so in the setting's text.
- Listening for these sounds all day is always-on microphone use. It needs an owner rule and an architect verdict before any build (PRIVACY and SAFETY rules; a child's profile and guests must not change what is listened to). It must also say whether it works when the robot sleeps.
- Rule A1 stands: audio is classified and dropped; the class is held in memory for at most 10 minutes and never written to disk, a log or a stored offer. No day log of classes. (This replaces an earlier draft of this note that kept a day log.)

## 5. Testing without a person

- Replay traces: the robot's own `turn-trace` and direction logs, plus a list of (time, class, bearing) events, fed to Home's ranking; the expected command list is the test.
- Synthetic sounds: generate files (tones, short clips from the Stack's 12 fixture classes once `SCENE-02b` fixtures exist). Write them to files; play nothing.
- Failing-first tests: smoke_alarm beats speech; a dog bark never turns the head twice in 15 s; no scan while the speaker is active; scan stops on a face; recenter at 20 s.
- Robot-side proof comes last and needs a person and sound allowed (a session that has that approval).

## 6. Build order

1. Home ranking and command rules with replayed traces (no robot, no rule change; priorities 2 to 5 only).
2. Robot `look_at` and `scan` in `spark/` behind the motion gate; proven on the robot when allowed.
3. Sound-tagging bench on fixture clips (`SCENE-SOUND-BENCH-01`), then thresholds.
4. Safety class notices, only after the decisions below.

## 7. Decisions (owner, 2026-12-15)

1. **Safety sounds** (smoke, glass, siren; shouting joins them): yes, alert only: "Something may be wrong, check the room." Never a detection claim.
2. **While asleep:** the robot wakes for safety sounds only. Everything else is heard awake only.
3. **Who is told:** owners only.
4. **Doorbell and knock:** yes, one slow look toward it, no spoken line.
5. **Quiet hours:** no scans and no looks inside the window; safety sounds are excluded. Default 22:00 to 07:00, configurable per home and per robot.

Settings shape: reuse `household.quiet_hours.from` and `.to` (exist, default 21:00 and 07:00 today; one definition). Open choices that follow: change the household default to 22:00, and add a device-scoped override `robot.quiet_hours.from` and `.to` that falls back to the household value. Both are settings-registry rows (`robotSettingsKeys.json`); no spec record changes, so no spec-first step.

## 8. Architect verdict and the rule to commit

Supersedes: nothing. It extends [scene awareness](scene-awareness-2026-11-13.md) (decision 17: sound is a hint, never a safety input) and `sound-events-2026-11-28.md`.

Verdict: **NEEDS-RULE-CHANGE**, read inline by the writing session against `RULES.md`, because the architect agent could not be launched (the routing hook refused a Claude helper while the local lane was full). It is not the agent's verdict and no verdict file was written. Rerun the agent before landing a build row.
- A1 (class never on disk) is met: the note keeps no day log and the notice wording names no class.
- A2 (`device.ambient` default `none`, an admin turns `continual` on per robot) is met, but it is silent on listening while the robot sleeps. A5 says it.
- A3 (an event is context; a notable event may become an offer and a notice for an away adult; anything else never speaks or notifies) allows the owner notice. It does not cover moving the head or waking the robot. A5 adds that.
- Decision 17 (sound is never a safety input) is kept: A5 keeps the event out of the safety-alarm module.
- Child and guest gates: A2 already bars a child's device and a guest; A5 repeats it.
- The owner's quiet-hours default (22:00) differs from `household.quiet_hours.from` (21:00): a settings choice, not a rule.

Draft of rule A5, for the "Ambient sensing" area of `docs/design/RULES.md`. Not edited here: only Jesse commits it, with `Owner-approved: 2026-12-15`.

> A5. **A heard sound may move a robot's head and wake it, never speak for it.** A robot an admin has set to `continual` (A2) may act on a typed event from the closed list: a doorbell or knock gets one slow look toward the sound; a smoke alarm, siren, glass break or shouting event may wake a sleeping robot, make it look toward the sound, and send owners one notification, "Something may be wrong, check the room." That wording is fixed. The robot says nothing aloud, makes no detection or safety claim, and the event never reaches the safety-alarm module, which only a real sensor alarm uses (A3, decision 17). No class, score or bearing is stored (A1). A look or scan is held inside quiet hours; a safety-class event is not. A child's own device and a guest never enable it. A robot's own microphone while asleep is read only by the sound tagger, and only after an admin turned `continual` on for that robot.

Backlog row (added to `docs/BACKLOG.md`, status: waiting on rule A5):

> - [ ] **ATTENTIVE-03: the robot looks toward heard sounds and scans the room** (M, Home and bot; record [robot-attend-and-scan-2026-12-15.md](robot-attend-and-scan-2026-12-15.md)). Objective: Home ranks heard events and sends `look_at`, `scan`, `recenter`; the robot only moves and sends facts. Acceptance: replayed traces in section 5 pass; doorbell gives one look and no speech; a safety-class event sends one owner notification with the fixed wording and never imports the alarm module; nothing inside quiet hours except safety; no class on disk. Reuse check: SCENE-02c to 02e, `quietHours()`, `search`. Out of scope: promoting sound to the alarm path (decision 17). Needs rule A5 and SCENE-02c. Exit: named tests. Status: design decided; rule A5 awaits owner commit.
