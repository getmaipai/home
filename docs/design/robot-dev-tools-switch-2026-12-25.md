---
title: "Developer tools for a hosted robot are a per-robot admin switch, off by default"
type: decision
audience: developer
status: accepted
date: 2026-12-25
---
Summary: A robot program that Home runs opens its developer tool routes only when started with `MAIPAI_DEV_UNIT_TOOLS=1`. Home now keeps a per-robot switch for that, off by default and for admins only. Changing it restarts that one robot's program.

## Context

- On-robot checks (card, battery, echo reference) call the robot program's lab tool route. The program refuses it unless its environment has `MAIPAI_DEV_UNIT_TOOLS=1`.
- Home starts the program (`register` in `backend/src/lib/robotHost.ts`) with the hub's environment plus `linkEnvironment(host)`. Before this change the only way to set the variable was the Home service's own environment: every hosted robot got it, and it needed a restart of Home.
- The route is in the robot program, not in Home. It answers only callers on the hub computer itself and has its own allow-list of tools. Home adds no route that calls a robot tool.
- The variable name is not tied to one robot model. Any bot built on the shared host reads the same name.

## Decision

1. The host record (`host.json`) gets `devTools?: boolean`. Absent means off.
2. `linkEnvironment(host)` adds `MAIPAI_DEV_UNIT_TOOLS=1` only when `devTools` is `true`. The start environment is read from the current record at each start.
3. `PUT /api/robots/hosts/{deviceId}/dev-tools` with `{ "enabled": boolean }`, owner or admin only, saves the value and restarts that robot's program when the value changed. It answers `{ enabled, restarted }`.
4. `GET /api/robots/hosts/{deviceId}/software` reports `dev_tools` (an additive field).
5. The robot's page in Settings shows one switch, "Allow developer tools on this robot", to owners and admins, for a hosted robot only. It sits under Software and is built from the same section and row parts as the rest of the page.
6. A gateway-served robot is not offered the switch: Home starts that program without an environment of its own, so the value would do nothing. The software answer says so (`dev_tools_supported`), and the route refuses with a reason. The robot's page shows that reason in place of the switch.

## Consequences

- One robot can be opened for testing without touching the Home service or the other robots, and closed again from the same switch.
- While the switch is on, any program running on the hub computer can call that robot's allowed test tools. That is the same trust as before the change, now scoped to one robot and visible in Settings.
- The switch does not change a child or teen gate, consent, pairing or credentials. It adds no outbound connection.
- The restart drops the robot's connection for under a minute.
- The value lives in the host record, so a backup of Home carries it and Forget removes it.

## Supersedes

Nothing.

## Alternatives we turned down

- A household setting for all robots: wider than needed, and it hides which robot is open.
- An environment file read by the robot program: a second place for one value, outside Home's permissions.
- A switch that only Home's own code may use, with a Home route that proxies tool calls: more surface than the task needs.

## Where to read more

- Tests: `backend/tests/robotDevTools.test.ts`, `frontend/src/apps/settings/RobotDevTools.test.tsx`.
- The robot program's side: "Calling tools on a unit that Home hosts" in the StackChan repository's `docs/design/dev-remote.md`.
