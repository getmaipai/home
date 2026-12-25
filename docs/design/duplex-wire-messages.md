---
title: "Robot-to-Home messages on the two-way voice socket"
type: reference
audience: developer
status: current
date: 2026-12-24
---
Every JSON message a robot may send Home on `/api/voice/duplex`. `tests/robotOverheardWire.test.ts` fails when `routes/voiceDuplex.ts` handles a type this page does not name. Raw microphone frames are binary PCM s16le, 16 kHz mono. Every message is additive: an old Home ignores an unknown type.

| Message | Meaning |
|---|---|
| `hello` | Opens the call: endpoint, device, and optional `woke` (`wake_word`, `antenna`, `stare`) |
| `woke` | The robot saw a held look during the call (`woke: "stare"`) |
| `overheard` | `{type, started_ms_ago, ended_ms_ago}`: the next `(started - ended)` ms of microphone frames are a clip kept in the robot's memory before it was looked at; Home treats it as the first utterance (OVERHEARD-01) |
| `trace` | A stage the robot reports for a trace id Home gave it |
| `played` | How many milliseconds of a reply generation the robot played |
| `direction` | Bearing of the voice in radians |
| `evidence` | One "what I see" sample; Home stamps its receive time and judges a recent look by its own clock |
| `handled` | `{type, say?}`: the robot answered the last line itself (brightness, alarm, head, game, repeat). Home cuts its own reply and speaks `say` (at most 300 characters) in the companion's voice (ONE-WIRE-04) |

The one wire and why: [the decision](one-voice-wire-duplex-2026-12-24.md).
