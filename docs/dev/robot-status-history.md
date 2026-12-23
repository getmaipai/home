---
title: "Read a robot's status and history"
type: reference
audience: developer
---
Home stores what every robot reports and keeps it for 30 days, so an offline robot still answers with when it was last seen, its last power reading and a likely reason. Admins read it in Settings; a coding session reads it with `robot-status`.

## What is stored

`backend/src/lib/robotStatusHistory.ts` writes to the table `robot_status_history`. Both report routes feed it: the state frame (`PUT /api/devices/me/state`) and the body check-in (`PUT /api/devices/me/checkin`).

| Row kind | Written when |
|---|---|
| `online` | The robot's first report, or its first report after being offline |
| `change` | Power state, low battery, the battery level by ten percent, health state, asleep or awake, or a version changed |
| `sample` | Nothing changed for five minutes |
| `offline` | No report for 150 seconds, or the body's program says the robot itself is not connected |

Each row holds the clock stamp, online, power (state, volts, low, battery level), health (state and the worst check's message), asleep or awake, the program version and the firmware version. The newest row is the robot's last known state, so it survives a restart. Time the hub itself was down is not counted as the robot's outage.

Not stored: the robot's address, its network name, and listening, thinking or speaking. Those last three would be a clock-stamped record of when someone talked to the robot (design rule 6a).

## Routes

| Route | Who | Returns |
|---|---|---|
| `GET /api/devices/{id}/status` | Owner or admin session | Online, `last_seen`, `offline_since`, power, health, versions and `reason_hint` |
| `GET /api/devices/{id}/history?since=&limit=` | Owner or admin session | Stored rows, oldest first; `limit` up to 2000 |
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
```

The commands read the diagnostics key from `~/.config/maipai/diag-key` and never print it. `MAIPAI_HUB_URL` (default `http://localhost:3000`) and `MAIPAI_DIAG_KEY_FILE` point them elsewhere. A key lasts 7 or 30 days; when the hub refuses it, an owner or admin makes a new one in Settings, Home, Engines and AI, Assistant access. The key rules are in the [diagnose API reference](diagnose-api.md).

## Tests

- `backend/src/lib/robotStatusHistory.test.ts`: rows, samples, restart, the offline sweep, retention.
- `backend/src/routes/robotStatus.test.ts`: the real report routes, both readers, admin only.
- `scripts/robotStatusCli.test.ts`: the commands against a stand-in hub.
