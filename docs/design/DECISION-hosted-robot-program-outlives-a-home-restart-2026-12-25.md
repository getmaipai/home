---
title: "A hosted robot program keeps running across a Home restart, and Home adopts it"
type: decision
audience: developer
status: accepted
date: 2026-12-25
---
Summary: Home stops and starts every hosted robot program whenever Home itself restarts, about 60 times a day while sessions ship. Home now leaves a healthy program running when it exits under its service manager, and adopts it at boot when nothing about its start has changed.

## Context

- A hosted robot program is a sidecar (`backend/src/lib/robotHost.ts`, supervised by `backend/src/lib/sidecars.ts`). `registerGracefulExit` kills every sidecar when Home exits, and `reapStaleBotApp` stops any leftover program before each start.
- On 2026-12-24 Home shipped 63 times. Each ship restarted the StackChan program, which then forgot its head position and said it had tipped over. Robot history counted 111 "online" rows from 60 ship restarts.
- The service manager does not force the stop: the launchd job sets `AbandonProcessGroup`, and the program's output goes to inherited log files, not a pipe that closes with Home.
- The program holds no state a new Home process would break. It retries its Home connections with backoff, reads its token from its data directory each time, and has no exit tied to Home being away (StackChan `link/channel.py`, `link/checkin.py`, `link/supervisor.py`). The gateway opens one connection per request.
- No area of `docs/design/RULES.md` governs sidecars or hosted robot programs.

## Decision

1. A sidecar may declare `survivesHubRestart`. Home's exit handler leaves such a process running when Home runs supervised (`MAIPAI_SUPERVISED=1`, the installed service). A dev or test hub stops it as before, so no worktree hub leaves a program behind.
2. At every start Home writes a fingerprint beside the pid file (`host.start`): a SHA-256 of the command line, the executable's identity on disk and the start environment the sidecar adds. No secret is stored, only the hash.
3. Before a start, Home adopts a running program instead of starting one when all of these hold: the recorded pid is alive, its command line is our Bot app (`isOurBotApp`), that pid listens on the host's own port, the health check passes, and the stored fingerprint equals the fingerprint of what Home would start now. A new pin, a new port, a changed environment or a first pairing changes the fingerprint, so the program is stopped and started as today.
4. An adopted program is supervised like a started one: the same health check, crash item, backoff and stop. Home watches the pid instead of a child handle.
5. At boot with Robots off, or for a host whose device is gone, Home stops a leftover program.
6. This applies to every hosted bot (translating and gateway hosts), not one robot.

## Consequences

- A ship that changes neither the robot pin nor the host's ports leaves the robot program, its sockets and its posture memory untouched. The robot may answer "offline" for turns asked while Home is down.
- A program adopted from an older Home keeps the code it started with, which is correct: the release directory is part of the command line, so a new pin never adopts.
- Home can no longer read an adopted program's exit code, only that the pid is gone. The exit reason in robot history is `exited_while_adopted` (ROBOT-EXIT-REASON-01).
- What makes it hard: the program is not Home's child after a restart (no handle, no exit code, pid reuse), and Home's port lease trial-binds the host's ports before a start, which fails while the program holds them. Adoption runs before the lease and proves identity by pid, command line and listening port together.
- Not proven until a ship: the real launchd stop. Tests drive real processes through Home's exit handler and a fresh registry.

## Alternatives we turned down

- Reuse check: a service-manager job per robot (launchd or systemd) already keeps a process alive across a Home restart. We turned it down: it needs installer and root changes on every hub for each robot added, and a second supervisor beside the sidecar registry, which already has the health check, the crash item and the backoff.
- Make the program remember its head position across restarts. It hides this one symptom and still drops live sockets and turns.
- Ship less often. It is a habit, not a fix, and one ship still restarts every robot.

## Where to read more

- `backend/src/lib/sidecars.ts` and `backend/src/lib/robotHost.ts` for the supervisor and the host.
- `backend/tests/robotHost.test.ts` for the adoption tests.
- Architect verdict: APPROVED, 2026-12-25, item ROBOT-HOST-SURVIVE-01.

## Supersedes

Nothing.
