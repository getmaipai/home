---
title: "Send an urgent cue to Home"
type: reference
audience: developer
---
Any sensor can tell Home about smoke, a child with something dangerous, a fall, crying, a stranger, self-harm or an injury. Home ranks it first, acts at once and tells the adults with a fixed line of kind and who. The tier is off until `urgent.enabled` is on.

## Send a cue

`POST /api/urgent/cues` from a paired device or a signed-in adult. A robot session needs the route in the spec's robot-network list, which comes with the next spec tag.

| Field | Meaning |
|---|---|
| `kind` | `smoke`, `child_danger`, `fall`, `crying`, `stranger`, `self_harm` or `injury`. The list is fixed |
| `score` | 0 to 1 |
| `source` | `{ type: camera, microphone, phone, sensor_feed or chat, id }` |
| `subject_person_id`, `area` | Who and where, for the notice |
| `look` | `{ confirmed, method }` from the confirming look |
| `scene` | `playback`, `adult_facing`, `adult_in_room`, `alone`, `home_empty` |

Other fields are dropped and named in `dropped_fields`. A cue never carries words, pictures or sound. The answer lists `actions` (`attend`, `speak`) for the sender, plus `interrupted` and `dropped_questions`.

## What Home does

- Thresholds: look at 0.3, calm line at 0.5 after a look, notice at 0.6 (0.5 when alone). Each three false alarms in a context (kind, age band, part of day) raise the line and notice by 0.1, to 0.8.
- A scene in playback is ignored. An adult facing a child with a dangerous object means a look only.
- A fall asks "Are you okay?" and notifies after 15 s with no answer. Crying notifies after 30 s with no adult. Child danger repeats the line at 20 s and notifies again at 60 s.
- A repeated notice for one event waits 10 minutes.
- Notices are `urgent.<kind>` in the notification catalog: fixed templates, `immediate`. Anything not on the list is `passive`. An admin can drop only the stranger notice to `time_sensitive`.
- An urgent cue interrupts registered activities (`beginActivity`) and drops queued confirming questions. No question is asked on a robot assigned to a minor or in quiet hours.
- Every event is one row in `urgent_events` (`GET /api/urgent/events`, admins): kind, score, look, thresholds, actions, recipients. No frame, sound or transcript. No fact is written.

## What an adult can change

`PUT /api/urgent/kinds/{kind}`: crying and stranger can be turned off. Smoke, child danger and fall cannot, and self-harm and injury cannot be changed. Recipients can be narrowed but never emptied of adults. Child danger takes a raise of up to 0.1.

## Not wired yet

The crisis path in the chat turn and the sound-event path for smoke alarms do not send cues yet, and the robot-side detectors are a follow-up. Parked rule changes (I15, I17) are in `data-scratch/away-log.md`.
