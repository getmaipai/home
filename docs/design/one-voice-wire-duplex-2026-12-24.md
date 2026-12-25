---
title: "The two-way voice socket is the one robot voice wire"
type: decision
status: proposed
date: 2026-12-24
audience: developer
supersedes: one-voice-wire-2026-12-20
---
Summary: robots talk to Home on one wire, the two-way socket `/api/voice/duplex`. The host wire for robots (`/api/turn` plus a robot speech socket) is retired after the two-way path carries every behavior it has. Web chat, Go and tests keep `/api/turn` and `/api/stt/stream`.

## Context

[The 2026-12-20 record](one-voice-wire-2026-12-20.md) chose the host wire and planned to retire the two-way socket after FIX-03. The owner asked on 2026-12-24 why two ways exist and answered "yes to both" on superseding it, so this record replaces it. A Fable review on the same day reached the same verdict and corrected four facts the first draft got wrong:

- The 849 ms and 245 ms first-packet times are both the two-way path, with a playback lead of 14 and 4 packets. They are not a comparison of two wires, and no page may cite them as one.
- `/api/stt/stream` serves web chat and the `bot` repo. Only about ten robot-only lines there go (`stt.ts` lines 40 to 44, 81 to 85 and 97).
- Home hardcodes the surface "robot" on the two-way socket (`duplexDeps.ts` line 441). On the host wire the bot supplies the surface, `speaker_evidence` and `present`, so the bot can assert what only Home should decide.
- Home already owns the addressed gate, overheard clips, evidence samples, cues and played counts on the two-way socket. The host wire has none of them.

## Decision

The two-way socket is the only robot voice path. `/api/turn` and `/api/stt/stream` stay for non-robot callers, with the robot-only branches removed once no robot uses them. The `voice.duplex` household setting stops meaning "robots have no voice": off means take-turns on the same socket, not a 404.

## Consequences

Safe order, each step landing alone with its tests:

1. Fill the gaps on the two-way socket before anything is deleted:
   - Home-computed speaker evidence and `present` reach `runTurn`, so the memory recall in rule R5 can open.
   - The people gate (`turnGate.ts` line 60, `robotTurnDropped`) runs on two-way turns.
   - Rows and mood messages for screens are added, additive only.
   - The three failing duplex tests (VOICE-DUPLEXTEST-01) pass.
2. Make `voice.duplex` off mean take-turns on the socket.
3. StackChan and Reachy use the shared `DuplexClient` in `bot-host`. When Home speech fails, the host speaks a plain message, not a second voice path. Offline clips stay.
4. Count robot host-wire turns until they are zero, then delete the robot branches in Home and the old-path clients in `bot-host` and the bots.

A Home that lacks the two-way route returns 404, so Home ships before any bot drops its fallback. On firmware 0.3.1 the unit's echo reference is empty, so two-way on StackChan is take-turns until the firmware fix; it is still the one path.

Rule 12's port list holds "robot speaker evidence". This record retires the bot-asserted form in writing and replaces it with evidence Home computes on the socket. The wording is a separate change to `RULES.md`, which only the owner approves. Reachy decision 0004 (interim companion kit) is revisited: the kit's reason to exist ends when Reachy runs `DuplexClient`, and it is deleted then, not before.

## Alternatives we turned down

- **Keep the host wire (the 2026-12-20 choice).** It needs eight ports (addressed gate, naming, meeting, heard facts, sound glance, reply pause, cues, evidence), a 14-day zero-connection wait, and it lets the bot assert evidence.
- **Keep both.** A second copy is wrong even when faster (platform principle 1).

## Where to read more

- [The retired record](one-voice-wire-2026-12-20.md)
- [The two-way route](../../backend/src/routes/voiceDuplex.ts)
