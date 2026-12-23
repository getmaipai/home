---
title: "One small pulse record carries every robot's status, and Home keeps its history"
type: decision
audience: developer
status: proposed
date: 2026-12-23
---
Every robot sends one small record, `RobotPulse`: in full when something changes, as a two-field keepalive otherwise. Home keeps the latest pulse, a 30-day history and a daily rollup for a year, so a robot that drops off still answers what happened to it.

## Context

A robot dropped off the network on battery and nobody could read its last check-in. Home kept only the newest check-in per robot in memory (`backend/src/lib/robotCheckin.ts`), lost on restart. ROBOT-HIST-01 (landed first, `docs/dev/robot-status-history.md`) added the table `robot_status_history`, fed by the two report routes that exist today, and the readers. Those two routes carry different shapes per robot (the StackChan check-in, the `RobotState` frame), sent in full every 10 to 15 seconds whether or not anything changed. The owner asked for one design: every heartbeat carries battery, location and health or status such as "tipped on its side", small enough to cost little storage and little robot battery.

## Decision

1. **One record, `RobotPulse`, in commons spec.** Small enums and integers only:
   - `seq`, `ts`, `uptime_s`
   - `power`: `source` (plugged, battery), `level` (0 to 100) or `decivolts`, `flag` (ok, low, critical)
   - `posture`: upright, tilted, on_side, held, falling
   - `activity`: asleep, awake, talking, moving
   - `place`: a room id from place memory, or `dock`; never coordinates
   - `link`: `signal` (strong, medium, weak), `path` (home, away, other)
   - `health`: `state` (ok, warn, fail) and the names of the failing checks
   - `conditions`: the names of the motion conditions that are on
   - `version` and `boot_reason`: only on the first pulse after connect
   - `last_gasp`: critical_battery, shutting_down or updating, on the last pulse before the robot goes down
2. **Wire: `PUT /api/devices/me/pulse` on the robot's existing session.** No new connection and no new credential. A full pulse goes on connect and whenever a field changes. Otherwise a keepalive of `seq` and `ts` goes every 30 seconds, every 60 while the battery is low. Home marks the robot offline after three missed keepalives. The check-in and state routes stay accepted unchanged (additive).
3. **Shared code: `maipai_bot_host.pulse`.** It builds the record from seams (power, posture, place, link, health, conditions), diffs it against the last one sent and decides full, keepalive or last gasp. A bot declares the capability `pulse` and fills seams; it writes no pulse logic. A seam a body cannot fill is left out, never guessed.
4. **Home store.** The latest stored state per robot is a database row, so it survives a restart. History is one row per change plus one numeric sample (battery and signal, nothing else) every five minutes: about 350 rows a day per robot, under 1 MB for 30 days. No temperature is stored: the pulse carries none, only the health state and the names of failing checks. After 30 days a robot keeps one rollup row a day for a year: lowest and highest battery, hours online, count of incidents.
5. **Home writes the offline event, with a reason from the last pulse.** The last-gasp reason if there is one; else a critical battery flag gives "battery ran flat"; else a weak signal gives "lost Wi-Fi"; else unknown.
6. **Readers.** The status and history routes, the `robot-status` and `robot-history` commands, the timeline on the robot's settings page, and one line of turn context so a companion can answer "why did the robot go offline?" or "where is it?".

What is never written to disk:

- **`talking` and `moving`** (rule 6a). They stay in this process's memory for the live card and the turn context. Every stored row, the latest one included, holds asleep or awake only, because a clock-stamped "talking" would record when someone spoke to the robot.
- **The room id** (place memory P2 and P6). It stays in memory for "where is it?" while the robot reports. A stored row holds only `docked`: yes or no. No label, place name or room id reaches the history table, the rollup, a log or a backup, so forgetting a place has no history row to delete.
- **Any sensor reading of the room** (ambient A1). The pulse carries the robot's own power, link and health state, and nothing it senses about the home.

A pulse names no person.

Build order: spec first (`RobotPulse` in commons spec), then the hub, then the robots.

## Reuse check

| Prebuilt option | Used? | Why |
|---|---|---|
| ROBOT-HIST-01 table, routes, commands, page | Yes | The pulse feeds the same store and readers; nothing is built twice. |
| `RobotState` power and health records | Yes | The pulse seams read the same measurements; `RobotState` stays for the live card. |
| Motion governor condition names (`bot-host`) | Yes | `conditions` carries those names as they are. |
| MQTT keepalive and last will | No | It needs a broker, a second connection and a second credential on every robot. |
| A time-series database | No | A new service to install and back up; SQLite holds 350 rows a day easily. |

## Consequences

- Phase 1 (this change): robots send pulses beside their current reports; Home prefers the pulse for status, history and the offline reason.
- Phase 2 (not in this change): Home derives the battery notice and the health line from pulses, then the full 10-second frames can slow down. Until then the battery saving is only what the pulse itself costs: one small request every 30 seconds.
- A robot on old software keeps working; its history comes from its check-ins as today.
- The history table gains columns for posture, docked and signal, and a rollup table is added (one migration).
- After a restart Home knows whether an offline robot was on its dock, not which room it was in.

## Alternatives we turned down

- Adding the fields to the 10-second frame: it keeps the chatter and the per-bot shapes.
- Storing every pulse: about 8,600 rows a day per robot for no extra answer.
- Sending coordinates for place: a room id answers "where is it" and maps nothing of the home.
- Storing the room id in history: it would put place names outside place memory's encryption and its forget.

## Supersedes

Nothing. It extends ROBOT-HIST-01; the check-in and state routes are unchanged.

## Where to read more

- [Robot status and history reference](../dev/robot-status-history.md)
- [Diagnose API reference](../dev/diagnose-api.md), for the key the commands use
