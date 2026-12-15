---
title: "Robot attends to sounds and scans the room (design, 2026-12-15)"
type: reference
audience: developer
---
When the robot hears something that matters it should turn toward it, not stay facing a corner. The Stack already tags 12 sound classes. Home ranks them and decides; the robot only moves and sends facts. Safety sounds (smoke, glass) are alert-only and need an owner rule first. Nothing is built.

Design note, never published. Status: proposed.

## 1. Sounds and what each one does

The Stack's `POST /v1/audio/events` (at most 4 s of mono audio, kept only in memory, threshold 0.5, not yet benched: `SCENE-SOUND-BENCH-01`) returns one of 12 classes. Home's `hearStack.ts` calls it today. The chip's direction reading says where the sound came from.

| Priority | Classes | Robot does | Home does |
|---|---|---|---|
| 1 Safety | smoke_alarm, siren, glass_breaking, shouting | Look toward the sound, hold 5 s | Notify the owner in the app: "Something may be wrong. Check the house." No claim about fire |
| 2 People | speech (voice activity), own name, doorbell, door_knock | Turn toward it, stop on a face | Existing speak gate decides whether to answer |
| 3 Care | baby_crying | Look toward it | Notify only |
| 4 Pets | dog_barking, cat | Look once, no notice | Log as a fact for the day summary |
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
- Audio windows are classified and dropped. Only the class, a score and a bearing are kept, and only in the day log.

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

## 7. Open decisions for Jesse

1. May the robot listen all day for smoke, glass and siren sounds, and notify an owner? (Owner rule, architect verdict.) Default until decided: those classes are ignored.
2. Should this run while the robot sleeps, or only awake?
3. Who is notified: owners only, or every adult?
4. Is "look toward a doorbell or knock" wanted, or only people and pets?
5. Quiet hours for scans and looks (suggest none for safety, 22:00 to 07:00 for everything else).
