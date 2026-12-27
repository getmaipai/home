---
title: "Finding a thing: \"turn to the TV\""
type: explanation
audience: developer
---

# Finding a thing: "turn to the TV"

A robot asked to turn to something looks where it already faces, then where
it remembers the thing, then sweeps everything it can reach at level pitch.
It centers what it finds and keeps facing it. Phase 1, item FIND-01.

## Why it failed

- `look_by` adds to the current pitch, so a tilted head stayed tilted.
- A `turn` sent with a `look_direction` was cancelled by it: every move
  command starts by dropping the queued one.
- Home added up its own guess of the heading.
- Four stops did not cover the circle, each waited for the vision model, and
  nothing was said until the end.

## What is reused

| Piece | Use |
|---|---|
| `recognize()` (RECOG-01) | gains the want `find`; the Stack's Look (YOLOX) is the only detector in phase 1 |
| `place-landmark`, `recordSighting`, `bearingOffset` | memory of where things are, in the room's own bearings |
| `placeLabels.ts` | one word per thing |
| `narrate.ts` style | every spoken line is a fixed template |

`runTargetSearch`, `rememberedThingBearing` and `recordTargetSighting` are
deleted. No second memory, planner or label list is added.

## Records and wire (commons first, all additive)

- `perception-source.geometry`: `hfov_deg`, `vfov_deg` and the yaw and pitch
  limits. The robot declares a measured view; Home keeps no constant.
- `perception-input.pose`: `yaw_deg`, `pitch_deg`, `body_yaw_deg`, `settled`.
- `recognition-request`: `context.want` gains `find`, with `find.queries`.
- `recognition-result` objects gain `query`, `bearing_deg`, `elevation_deg`,
  `verified_by`.
- One command, `aim`: absolute `yaw_deg` and `pitch_deg` (both may be left out,
  meaning stay), `max_deg_per_s`, `hold_s`, `aim_id`. Pitch is positive down.
  The body follows when the neck would pass its limit.
- The robot answers `aim` with one picture on `/me/vision`, `purpose=find`,
  carrying `aim_id` and the pose it reached, or with `blocked` (`held`,
  `lying`) and no picture. Every other picture carries its pose too.
- A robot that does not declare `motion` and geometry gets no search, and
  neither does one whose `robot.vision` is `none`: nothing moves.

## The search

1. Say "Looking for the TV." unless it is found within about a second.
2. Look without moving.
3. Visit the remembered bearing, then level-pitch stops spaced just under the
   field of view across the reachable yaw, nearest first. Memory orders stops;
   it never removes one.
4. On a hit, turn by the box's offset and look again, at most twice, until the
   thing is within 5 degrees of the middle.
5. Hold there until the person speaks again. A held or lying robot does not
   move, and the motion gate and motor guard stay above the hold.
6. Write the sighting through `recordSighting`. A landmark whose direction was
   seen without it counts a miss.

"I looked all the way around" is said only after every reachable stop was
seen. Otherwise the line says what was not checked. After about 6 s, once:
"Still looking." The budget is 25 s, and "stop" ends it at once.

## Privacy

A `find` picture is looked at once and dropped (robot vision R1). It is not
captioned, stored or logged. Logs carry counts and milliseconds only (P2). A
screen is a box and is never read (P3). A guest hears no place detail (P5).
People and pets are never stored as landmarks.

## Rule change

Owner-approved: 2026-12-26. Place memory P1 named only a robot's survey. It
now covers any allowed look: a survey, a search a person asked for, an
ordinary robot picture, and an admin-added camera. Still records only, never
a picture.

## Later phases

Height and companion priors, any word (OWLv2), a closed-question verifier,
one shared memory path, and fixed cameras. Each needs its own verdict.

## Supersedes

- The named-target sweep in `duplexDeps.ts` and its `robot_target` landmark
  rows.
- The "from a robot's survey" wording of place memory P1
  ([place memory](place-memory-2026-12-15.md)).
