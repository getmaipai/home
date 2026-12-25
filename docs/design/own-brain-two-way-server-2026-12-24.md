---
title: "Adopt the local two-way voice server as the own brain"
type: decision
audience: developer
status: proposed
date: 2026-12-24
---
A robot with its own AI starts the local two-way server from commons `bot-host` on loopback and points its normal client at it. There is no second voice path. The old turn-by-turn code goes only after the bot's own end-to-end tests pass against this server.

## Context

[The one-wire decision](one-voice-wire-duplex-2026-12-24.md) makes `/api/voice/duplex` the one robot voice path. A robot without a Home needs something answering on that socket. Commons `bot-host` 0.78.0 (tag `bot-host-v0.78.0`) adds `speech/duplex_wire.py` (the wire, `WIRE_VERSION` 1) and `speech/duplex_server.py` (a per-connection transcriber factory, a random per-start secret, Origin and Host checks, an idle timeout).

## Decision

Start the server only when the brain is own-AI: `DuplexServer(Seams(transcriber, reply, speak, ...), cookie=<random per boot>)`, `await server.start()`, then `DuplexClient(server.base, ...)`. Three seams carry the bot's engines:

- `transcribe(audio) -> str` (16 kHz s16le), wrapped by `UtteranceTranscriber` (one per connection), which finds utterances with an energy gate. An engine that streams partials supplies `push(block)` instead.
- `reply(text, history, context)` yields text chunks. `history` is what was actually played; `context` has `generation`, `device`, `direction_rad`, `evidence`.
- `speak(text)` returns 16 kHz mono s16le PCM.

StackChan maps `LocalBackend` speech-to-text, model call and text-to-speech to the seams. Its spoken-command table maps to `Seams.robot_command`, and the `handled` message already covers local phrases. Reachy `host/` wires the same three seams over its speech engines.

## Consequences

- Home has gates, people evidence, memory and overheard turns; the server does not. It has no speaker-aware overlap gate, reads `overheard` clips as live sound, and sends no trace, offers or notices. Limits: 64 KiB frame, 2 sessions, 5 s for a client that stops reading, 2 minutes of reply audio, 24 history lines.
- `_run` in StackChan `turn.py` can be deleted once the own-AI path passes the same tests as the Home path against this server. Nothing Home-only stays in `_run`.
- Acceptance: `bot-host/tests/test_duplex_server.py` (real client, barge-in, stop word, `handled`, take-turns, disconnect, hostile peer; the Home turn fixture is rebuilt from `duplexSession.ts`, not a live capture).

## Alternatives we turned down

Keeping `_run` as a permanent second path would leave two voice paths, which platform principle 1 forbids.
