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
| `hello` | Opens the call: endpoint, device, and optional `woke` (`wake_word`, `antenna`, `stare`, `soft_word`). `soft_word` is not a wake word: the robot woke quietly for its name in a sentence and the `overheard` clip that follows is judged (SOFT-WORD-01) |
| `woke` | The robot saw a held look during the call (`woke: "stare"`) |
| `said` | `{type, text}`: the robot said this line by itself (an announce), outside any reply. The addressed gate then knows what the person may be answering; when the line ends as a question Home answers with `listen` (REPLY-EXPECTED-01). Also valid as the `said` field of `hello`, for a line said just before the call opened |
| `overheard` | `{type, started_ms_ago, ended_ms_ago}`: the next `(started - ended)` ms of microphone frames are a clip kept in the robot's memory before it was looked at; Home treats it as the first utterance (OVERHEARD-01). After a `soft_word` hello, Home answers only when the words use the robot's name as address (a mention drops), reads `robot.wake.soft_word` (off drops) and `robot.wake.soft_word_sensitivity` (how sure the judge must be for a name the rules cannot place), applies quiet hours and the people gate as for a look wake, and computes the speaker itself (nothing the robot says about who spoke is read). A drop, or a clip that is never taken, is answered with a `cue` `relax` so the robot sleeps again with no sound; a speaker Home does not know to be an adult, with nobody seen at the voice (a television, a child, a stranger), is dropped, never asked aloud; a kept clip stores and starts nothing until it is answered: no words in the trace, memory, heard fact or voice learning, no early model start, no television check on its words, no ambient sound listening on its audio; a gate that fails drops it. The clip is one object with its own lifetime: every utterance that begins while its audio is fed belongs to it, however late its words come, and the words are judged together as one line; a dropped clip's words are kept nowhere (not in the recent lines the judge reads, not in an offer), and an offer made for a clip lapses after 6 s. Judging a clip changes nothing: the gate returns a verdict plus a commit, run only after the final outcome stands (an answer that also passes the television check, or an offer that holds its words); a dropped clip, a lapsed offer, a timeout or a judge error commits nothing, and a result that no utterance owns while a clip is open or has just ended is dropped, never a live line. Draft rule A2a (owner decision, logged by the coordinator): the speaker embedding of a kept clip, and the household voice lookups made from it, are allowed before the verdict as an input to the addressed judge, because they run on the home's own Stack, only read the stores, and live no longer than the clip: no cache beyond the clip's own entry (released when the clip ends by any path), no counters, no last-heard stamps, and neither the embedding nor a name reaches a log. The television check on a clip runs read only; what it would teach the learner, the offer counters and the labels all wait for the commit. An offer changes only its held words for 6 s, its offer count and the cue, and a notice or a second offer from a clip is dropped. A clip has its own trace and never writes on a live line's trace, words or state |
| `trace` | A stage the robot reports for a trace id Home gave it |

A dropped clip leaves a trace in Home's timeline (stages, character count, the reason word, never its words); the trace id still goes to the robot so it can report its own stages, but with `words:false` even when word keeping is on. Only a clip that was answered becomes a live turn and follows the live rule.
| `played` | How many milliseconds of a reply generation the robot played |
| `direction` | Bearing of the voice in radians |
| `evidence` | One "what I see" sample; Home stamps its receive time and judges a recent look by its own clock |
| `handled` | `{type, say?, retry?}`: the robot answered the last line itself (brightness, alarm, head, game, repeat). Home cuts its own reply and speaks `say` (at most 300 characters) in the companion's voice (ONE-WIRE-04). With `retry: true` and no `say`, Home instead answers the same words again, for a robot that just did something that changes the answer, such as taking a picture |

The one wire and why: [the decision](one-voice-wire-duplex-2026-12-24.md).

## Messages Home sends the robot

One `transcript` message with `role: "assistant"` precedes each sentence's audio, so a robot can show and keep the words it is about to play. A robot whose hello lists `capabilities: ["reply_mood"]` also gets one `{type:"cue",cue:"mood",mood}` before the first sentence of a reply when the turn expressed a mood (names: commons `spec/vocab/reply-moods.json`); a robot that does not declare it is sent none. See [the mood note](two-way-reply-mood-2026-12-25.md).

A robot whose hello lists `capabilities: ["go_on_cue"]` gets `{type:"cue",cue:"go_on"}` when the person pauses in the middle of a thought, at most once per utterance and only while no reply is playing. It nods and says nothing.

A robot whose hello lists `capabilities: ["playout_buffer"]` holds reply audio before it plays it, so Home sends up to 1000 ms ahead (1500 ms while the voice engine is slow) instead of 200 ms. What counts as heard still comes only from its `played` reports.
