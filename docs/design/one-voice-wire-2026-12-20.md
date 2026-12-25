---
title: "Use the host wire as the one robot voice wire"
type: decision
audience: developer
status: superseded by one-voice-wire-duplex-2026-12-24
date: 2026-12-20
---
The host wire is the end state for both robots. Before D1 retires the duplex wire and Reachy kit, every duplex-only behavior below must be ported to the host wire or deliberately dropped; nothing is deleted first.

## Context

Reachy's interim kit uses `/api/voice/duplex` (`duplexSession.ts`, `duplexDeps.ts`, and `robotAddressedCue.ts`). StackChan and the replacement Reachy host use `routes/stt.ts`, `/api/turn`, and `bot-host`. The parity inventory below is based on those implementations. `backend/tests/duplexParityList.test.ts` checks the `DuplexMessage` type names against this record.

## Decision

Keep one wire: the host wire. Use the speech socket in `routes/stt.ts` for audio and transcript events, `/api/turn` for robot turns, and local `bot-host` cues and body commands. Port missing behaviors before retiring the duplex wire.

| Duplex behavior | Host wire today | Disposition |
|---|---|---|
| `look`, `audio`, `flush`, `transcript` | `routes/stt.ts` streams speech results; `bot-host` handles playback locally, but there is no parity contract for duplex generations, flush fades, or duplex transcript delivery | Port in FIX-03 where needed for Reachy host parity |
| `state` (`listening`, `thinking`, `speaking`) | Host loop owns local listening and playback state; no duplex state message | Port state cues in FIX-03 only where the host lacks equivalent behavior |
| `command` (`sleep`, `look_at_speaker`, `send_evidence`) | Host has sleep and local speaker direction; `/api/turn` accepts `speaker_evidence` and `present`; bot-host owns local controls | Port evidence request behavior in FIX-03; keep local controls local |
| `command` `glance_sound` with `kind` and optional `yaw_deg` | Host speech socket reports sound events, but no matching glance contract is present in the cited host path | Port in FIX-03 if Reachy host does not already act on local sound events |
| `RobotCommandMessage` (`volume`, `turn`, `look_direction`, `face_front`, `hold_still`, `look_at_speaker`) | `bot-host` has local movement and volume controls; compare individual command support during FIX-03 | Port unsupported commands in FIX-03 |
| `RobotCueMessage` (`notice`, `offer`, `relax`) and turn `cue` | `bot-host` has local cues; `/api/turn` does not carry body cues | Keep cues local and port missing cue mappings in FIX-03 |
| Addressed gate, its decisions and log | Home's addressed gate and log are duplex dependencies; host `/api/turn` does not apply this gate | Port gate and logging in FIX-03, reusing existing addressed records |
| TV direction drop | `routes/turn.ts` applies `automaticTvDirectionDropForTurn` for robot turns | Ported already |
| `nameVoice` | Duplex enrolls a voice name, with naming-only behavior | Port in FIX-03, preserving naming-only scope |
| `meetVoice` | Host turn accepts speaker evidence, but no met-at-home enrollment path is wired through `routes/stt.ts` plus `/api/turn` | Port in FIX-03 |
| `heardFact` | Host turns carry speaker evidence, but no equivalent heard-fact call is visible in the host path | Port in FIX-03 |
| Ask answers (`ask_answer` offer approval) | `/api/turn` accepts `ask_answer`; duplex passes `offer_id` and approval | Ported already |
| Reply pause and resume (`play`, `trail`, `hold`, `resume`, `drop`, `stop`) | Host playback is local; speech socket endpointing handles pauses, but not duplex reply playback pause semantics | Port in FIX-03 if required by Reachy host; otherwise drop the duplex-only playback protocol because host audio is local |
| Edge partial pause work | Host `SttSession` supports endpointing when Smart Turn is enabled; no duplex partial protocol | Ported for endpointing; duplex speculative work remains FIX-03 parity review |

## Consequences

Migration order: FIX-03 ports the required behaviors; then Reachy runs the host; then FIX-01 records zero duplex connections for 14 days; then D1 retires the duplex wire and kit. The existing Reachy decision 0004 already says to delete the kit when the host replaces it. This record does not authorize deletion before those gates.

## Alternatives we turned down

Keeping two permanent voice wires duplicates behavior and leaves StackChan and Reachy with different capabilities. Deleting the duplex wire before parity would violate the port-before-delete rule.

## Where to read more

See [the duplex session implementation](../../backend/src/lib/duplexSession.ts) for message definitions.

## Messages the robot sends Home on the duplex wire

Every robot-to-Home JSON message `routes/voiceDuplex.ts` handles is named here; `tests/robotOverheardWire.test.ts` fails when a new one is not. Raw microphone frames are binary PCM s16le, 16 kHz mono. Every message is additive: an old Home ignores an unknown type.

| Message | Meaning |
|---|---|
| `hello` | Opens the call: endpoint, device, and optional `woke` (`wake_word`, `antenna`, `stare`) |
| `woke` | The robot saw a held look during the call (`woke: "stare"`) |
| `overheard` | `{type, started_ms_ago, ended_ms_ago}`: the next `(started - ended)` ms of microphone frames are a clip kept in the robot's memory before it was looked at; Home treats it as the first utterance (OVERHEARD-01) |
| `trace` | A stage the robot reports for a trace id Home gave it |
| `played` | How many milliseconds of a reply generation the robot played |
| `direction` | Bearing of the voice in radians |
| `evidence` | One "what I see" sample |
