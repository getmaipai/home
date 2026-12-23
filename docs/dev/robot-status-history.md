---
title: "Read a robot's status and history"
type: reference
audience: developer
---
Home stores what every robot reports and keeps it for 30 days, so an offline robot still answers with when it was last seen, its last power reading and a likely reason. Admins read it in Settings; a coding session reads it with `robot-status`.

## What is stored

`backend/src/lib/robotStatusHistory.ts` writes to the table `robot_status_history`. Three report routes feed it: the pulse (`PUT /api/devices/me/pulse`, the spec record `RobotPulse`), the state frame (`PUT /api/devices/me/state`) and the body check-in (`PUT /api/devices/me/checkin`). The design is in [the robot pulse decision](../design/robot-pulse-2026-12-23.md).

| Row kind | Written when |
|---|---|
| `online` | The robot's first report, or its first report after being offline |
| `change` | Power state, low or critical battery, the battery level by ten percent, health state, asleep or awake, posture, on or off the dock, or a version changed |
| `sample` | Nothing changed for five minutes |
| `offline` | No report for 150 seconds, or the body's program says the robot itself is not connected. A robot that sends pulses: three missed keepalives (95 seconds, 190 on a low battery), or at once on a last gasp |

Each row holds the clock stamp, online, power (state, volts, low, battery level), health (state and the worst check's message), asleep or awake, the program version and the firmware version. The newest row is the robot's last known state, so it survives a restart. Time the hub itself was down is not counted as the robot's outage.

Not stored: the robot's address, its network name, and listening, thinking, speaking, talking or moving. Those would be a clock-stamped record of when someone talked to the robot (design rule 6a). The room from a pulse is not stored either, only whether the robot is on its dock (place memory P2).

## The pulse

A robot sends a full pulse on connect and when a field changes, and a keepalive (`seq` and `ts` only) every 30 seconds, every 60 on a low battery. Home answers a keepalive it cannot place (after a hub restart) with 409, and the robot sends a full pulse next.

| From the pulse | Stored as |
|---|---|
| `power` | Power state, volts, battery level, low and critical |
| `posture` | `posture`: upright, tilted, on_side, held or falling |
| `place` | `docked` yes or no. The room id stays in memory |
| `link.signal` | `signal`, rewritten on the newest row at most once a minute |
| `health` | Health state and the names of the checks that are not passing |
| `activity` | Asleep or awake. Talking and moving stay in memory |
| `last_gasp` | The `reason` on the offline row, written at once |

An offline row carries a `reason`: the robot's last gasp (`critical_battery`, `shutting_down`, `updating`), else `battery_flat` when the last pulse said critical, else `lost_wifi` when its signal was weak, else `unknown`. The status answer repeats it as `offline_reason` and spells it out in `reason_hint`.

Once an hour each finished day becomes one row in `robot_status_daily` (lowest and highest battery, minutes online, incidents), kept for a year. An incident is going offline, falling or tipping onto its side.

When a person names a robot in Home chat, the turn context gets one line per robot from `robotStatusLines`: where an online robot stands, or since when and why an offline one is quiet.

## Routes

| Route | Who | Returns |
|---|---|---|
| `GET /api/devices/{id}/status` | Owner or admin session | Online, `last_seen`, `offline_since`, power, health, versions and `reason_hint` |
| `GET /api/devices/{id}/history?since=&limit=&days=1` | Owner or admin session | Stored rows, oldest first; `limit` up to 2000; `days=1` adds the daily rollups |
| `PUT /api/devices/me/pulse` | The robot's own session | 204, or 409 when Home needs a full pulse first |
| `GET /api/operator/diagnose/robots` | Diagnostics key | The status of every robot |
| `GET /api/operator/diagnose/robots/{robot}/status` | Diagnostics key | The same status |
| `GET /api/operator/diagnose/robots/{robot}/history` | Diagnostics key | The same history |

`{id}` and `{robot}` take the device id or the robot's name in any letter case. `reason_hint` is built only from stored data, for example "The last reading was low battery (6.6 volts, 12%), so it most likely ran out of power."

## Commands

Install once on the machine that runs the hub:

```bash
bash scripts/robot-status.sh --install
```

It copies the script to `~/.local/bin` as `robot-status` and `robot-history`.

```text
robot-status                      every robot, one line each
robot-status rivet                last seen, last power, health and the likely reason
robot-history rivet --since 24h   stored rows from the last day (also 7d, or an ISO time)
robot-history rivet --limit 50 --json
robot-history rivet --days        adds the daily rollups, kept a year
```

The commands read the diagnostics key from `~/.config/maipai/diag-key` and never print it. `MAIPAI_HUB_URL` (default `http://localhost:3000`) and `MAIPAI_DIAG_KEY_FILE` point them elsewhere. A key lasts 7 or 30 days; when the hub refuses it, an owner or admin makes a new one in Settings, Home, Engines and AI, Assistant access. The key rules are in the [diagnose API reference](diagnose-api.md).

## Tests

- `backend/src/lib/robotStatusHistory.test.ts`: rows, samples, restart, the offline sweep, retention.
- `backend/src/lib/robotPulse.test.ts`: what a pulse stores and what it never stores, keepalives, offline reasons, last gasp, daily rollups.
- `backend/src/routes/robotStatus.test.ts`: the real report routes, both readers, admin only.
- `backend/tests/robotPulseContext.test.ts`: the line a companion gets when a person names a robot.
- `scripts/robotStatusCli.test.ts`: the commands against a stand-in hub.
