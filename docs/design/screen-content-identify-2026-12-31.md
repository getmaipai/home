---
title: "Make screen content identification work from a robot"
type: reference
audience: developer
status: proposed
date: 2026-12-31
---

Home has most screen-reading parts, but no proven robot path joins sound, camera, identification, short-lived knowledge and an addressed answer. The first slice must make a robot answer “what are we watching” through the real turn runtime while keeping private-screen words out.

# Make screen content identification work from a robot

## The chain

Status terms describe the current evidence. “Built and never run on a robot” means tests or code exist, but no recorded real-robot proof was found. “Built and failing” means the requested accept test currently fails. A passing accept test is not proof on physical hardware.

| Link | Implementation | Covering test and evidence | Status |
|---|---|---|---|
| Sound is heard and its bearing is known | Robot `agent/home_client.py`, `HomeClient` sound path (`bearing_live`, `_sudden_sound`); `sound_out.py` is playback only. DOA comes from robot microphone/body input. | `backend/tests/accept/sound_glance.test.ts`, first case fails: trace says `DuplexPlayer.__init__() got an unexpected keyword argument 'buffered'`; no glance bark is observed. Robot design `docs/design/reachy-experience/people-and-sources-design.md` covers sound as a source. | built and failing |
| Bot turns to it | Robot `agent/home_client.py`, `head_target_deg` and sound reflex path; commons `bot-host` has `presence/attention.py` and `presence/doa.py` for shared attention math. | `backend/tests/accept/sound_glance.test.ts`: same DuplexPlayer constructor failure prevents its scenario from exercising the reflex. No physical run evidence found. | built and failing |
| Source classed as screen or loudspeaker | Home `backend/src/lib/hearStack.ts` (`classifyWindow`) and `perception/reactionListening.ts`; robot has `loudspeaker` state in `agent/home_client.py`, but no proven shared source classification from camera plus sound. | `sound_glance.test.ts` is blocked at voice-session startup. No accept test asserts screen/loudspeaker source classification end to end. | designed only |
| Its speech kept out of turns and wake | Robot `agent/media_words.py` plus installed commons `bot-host/speech/media_words.py` gate four-second clips while idle; Home `perception/reactionListening.ts` and `mediaDialogue.ts` retain only media words. This does not establish that TV speech cannot trigger wake or enter an ordinary turn. | `backend/tests/accept/media_dialogue.test.ts` fails: model request contains no `investigate_screen` tool, so the screen tool branch and media-word integration assertion never run. | built and failing |
| Frames of screen captured | Home `robotVision.ts` (`pictureOnce`), `/api/devices/me/vision`, and `investigateScreen.ts` robot picture path. Current screen tool takes one JPEG. | `backend/tests/accept/whats_playing.test.ts`: title frame not named; `PERCEPT-01` has no `/images/text/read` request. Robot camera tests cover the capture seam, not a screen-content burst. | built and failing |
| Screen read: title cards, captions, channel marks, logos, performer faces | Home `perception/privateScreen.ts` (`lookAtScreen`), `investigateScreen.ts` (`readText`), `logoMemory.ts`, `performer.ts`; Stack `POST /v1/images/text/read`; logo and performer comparison is local after words-only lookup. | `screen_private.test.ts` 2/2 pass; `identify_thing.test.ts` 6/6, `logo_memory.test.ts` 2/2 and `performer_recall.test.ts` 3/3 pass. `whats_playing.test.ts` fails `PERCEPT-01` and `PERCEPT-L3`; reader call is absent on the actual accept turn. | built and failing |
| Playing audio transcribed as media words | `perception/investigateScreen.ts` calls `requestDialogueClip` and `transcribeAudioClip`; `reactionListening.ts` transcribes reaction clips and `mediaDialogue.ts` keeps text in process memory for 60 seconds. | `media_dialogue.test.ts` fails because the addressed model turn did not offer/call `investigate_screen`; no audio transcript reached the tested tool. | built and failing |
| Music identified | Existing `lib/music/identifySong.ts`, library fingerprints, optional AcoustID/Shazam paths per `docs/design/music-identify-2026-11-13.md`; not wired as a check in `investigateScreen.ts`. | Music-specific tests cover the music feature, but none of the seven requested tests proves music recognition from a TV stream. | designed only |
| Local or keyless search turns clues into a title | `investigateScreen.ts` calls `householdSearch` with `webOnly: true`; `buildOutboundQuery` is the outbound words gate. This is configured household web search, not a local catalog resolver. | `whats_playing.test.ts` title case fails before a search result can ground a name. No requested test proves a keyless/local source. | built and failing |
| Answer held as short-lived knowledge | `perception/mediaDialogue.ts` stores media dialogue per device in memory, 60 seconds; `investigate.ts` holds evidence only for one call. No unified title record joins screen and transcript evidence for the next question. | `media_dialogue.test.ts` cannot reach tool; no accept test proves a title survives to a later addressed question and expires. | designed only |
| Said when person asks “what is this” or “what are we watching” | `investigate_screen` registration and execution in `turnMachine` / `investigateScreen.ts`; `whatIsPlaying.ts` reads Home player or Home Assistant state. | `whats_playing.test.ts` 0 pass, 3 fail; test line 132 says `the screen was never read`. `media_dialogue.test.ts` says question never reached screen tool. | built and failing |
| Private screens never read aloud or searched | `perception/privateScreen.ts` classifies first; anything except `media` returns no lines. `investigateScreen.ts` exits on private/unsure. `outboundWords.ts` rejects private-screen evidence. | `screen_private.test.ts` passes 2/2 (24 assertions); `identify_thing.test.ts` passes 6/6 (49 assertions). | built and proven |

## Failing tests and root causes

Each requested file was run alone from `backend/` with `bun test tests/accept/<file>`. The initial temporary-directory `ENOTEMPTY` sweep warning did not determine any verdict.

| File | Result | Root cause in code |
|---|---|---|
| `whats_playing.test.ts` | Fail, 0 pass, 3 fail, 147.06 s. Title not named; `PERCEPT-01` reader route absent; `PERCEPT-L3` says screen was never read. | `investigateScreen.ts` is behind the model-selected `investigate_screen` tool. The accept turn does not select/call that tool, so `defaultDeps.readText` and `getStackClient().readPictureText` never run. The title is not lost inside OCR; the call path is absent. The second screenshot is additional evidence of the same gate and cannot establish OCR behavior because no reader call occurred. |
| `sound_glance.test.ts` | Fail, 0 pass, 2 fail, 98.65 s. | The robot speech runtime instantiates `DuplexPlayer` with unsupported `buffered`; startup closes before bark handling. The speaker-by-bark assertion also sees zero audio because the same constructor error stops the session. This is an API/version mismatch at the robot voice adapter, not evidence that DOA math is wrong. |
| `media_dialogue.test.ts` | Fail, 0 pass, 1 fail, 230.97 s. | The test requires an `investigate_screen` tool call, but the model turn did not include/call it. `mediaDialogue` and `/media-words` cannot supply evidence to a tool branch that was not entered. Tool discoverability/selection and robot audio delivery are separate uncovered links. |
| `screen_private.test.ts` | Pass, 2 tests, 24 assertions, 4.86 s. | No failing root cause. The private-first guard is exercised and passes. |
| `identify_thing.test.ts` | Pass, 6 tests, 49 assertions, 12.47 s. | No failing root cause. This proves the tested identify-thing path only, not the robot screen chain. |
| `logo_memory.test.ts` | Pass, 2 tests, 39 assertions, 13.55 s. | No failing root cause. This proves local logo memory behavior only. |
| `performer_recall.test.ts` | Pass, 3 tests, 10 assertions, 7.44 s. | No failing root cause. ONNX initializer warnings were emitted; test verdict passed. |

`PERCEPT-ACCEPT-01` is partly confirmed and needs correction: `whats_playing.test.ts` fails as recorded, but its current evidence is `PERCEPT-01` plus `PERCEPT-L3`, not a claim that OCR itself failed. The two voice tests named in the backlog were not among the requested runs, so this job does not reconfirm their current status. `ACCEPT-ISOLATION-01` remains unconfirmed: the requested files were run individually, not in a shared process. Do not attribute its candidate cross-test state without the specified shared run. `FIND-01` is accurately open for finding/aiming at a named target; it is adjacent body machinery and does not itself connect “what are we watching” to the screen tool.

## Search without an outside dependency

Today `investigateScreen.ts` sends words through Home’s `householdSearch({webOnly:true})`. Its actual engines depend on household search configuration. The code does not require a per-query API key itself, but an enabled provider may have its own access, account or service requirements. This is not a dependable keyless/local content resolver. No screen still or crop is passed to this search. Search comparisons below were checked 2026-12-31.

| Option | Clues it fits | Key/account and data boundary | Verdict |
|---|---|---|---|
| Home local media library and player metadata (`whatIsPlaying.ts`, `identifySong.ts`) | Exact title/artist/series or locally fingerprinted track | Local, no external account; words or audio fingerprints stay in the home unless the existing online song setting allows lookup | First check. Best privacy and precision when the household has the item or player metadata. |
| Self-hosted SearXNG through Home `householdSearch` | Title cards, two caption lines, channel marks, public performer names | No provider key if configured with keyless engines; query words leave the home to those engines. Must pass `buildOutboundQuery`; never send screen pixels, person descriptions or private text | Best general keyless web fallback. Respect engine terms and household setup. |
| Wikidata Query Service | Exact title, channel, work type and linked cast facts | Anonymous GET/POST; no account. Query words leave the home. Public graph coverage is uneven and fuzzy text search is a poor fit. | Useful second lookup for structured exact clues, not primary title search. Wikimedia documents anonymous query limits. |
| MusicBrainz | Song or artist clues, recordings and releases | No API key; meaningful User-Agent required. Search terms leave the home. It is music metadata, not TV episode identification. | Use for music metadata only; not a general media-title resolver. |
| Local Jellyfin/Kodi/Home Assistant metadata adapters | Exact title, episode and series from a household player/library | Local connection and household credentials already configured; no third-party query. | Preferred when an integration already exposes “now playing”; do not add another catalog mirror. |

On an addressed ask only ("what is this", "what are we watching"), send selected words: title-card text, up to two short caption lines, a channel mark, or a public performer name. A look nobody asked for sends at most a title or product name and its kind, never heard or read words (rule I24). Remove household names and person descriptions before search. A model-generated synopsis may use returned pages as evidence, but may not add private text or image bytes to a query. I5 forbids words describing a person as well as any words copied from a private screen. A still of published media is only eligible under the exact I18 gate; this design does not need it.

## Models and timing

| Link | Current Stack or local model call | Timing evidence |
|---|---|---|
| Sound class | Stack `hearStack.ts` event classifier, called by `reactionListening.ts`; current implementation routes to configured Stack speech/audio parts. | No screen-identification latency measurement found. Measure classify-to-event and bearing age on device. |
| Picture source / screen class | `investigateScreen.defaultDeps.classify` calls Home `askPictureBytes` through Stack chat vision role. `recognize.ts` uses Stack look (`YOLOX` route) for general objects, not a media/private screen verdict. | No measured call latency in repo for this chain. |
| Text | `getStackClient().readPictureText` -> Stack `/v1/images/text/read`; model/engine identity is Stack-owned and not pinned in Home. | No measured OCR latency found. API timeout is 20,000 ms, which is a bound, not a measurement. |
| Speech to text | `transcribeAudioClip` through `lib/stt.ts`; design notes list Moonshine tiny default, with Parakeet options depending on Stack install. | No screen-dialogue timing measurement found. `investigateScreen` allows six clips, up to 60 seconds total. |
| Cue extraction / synopsis | `completeViaStackRequest("chat", ...)` in `investigateScreen.ts`, with fixed JSON schemas. | 30,000 ms timeout per call; no measured median/p90 in repo for this path. |
| Search | `householdSearch`, configured household search providers. | No screen search latency measurement found. |
| Music | Home `identifySong`; local fingerprint first, optional external lookup under music setting. | Use existing music benchmark/trace; no TV-specific timing found. |

The current `investigateScreen` path captures one still. That is inadequate for changing title cards, captions and channel marks. The design must consume a bounded ordered burst and deduplicate stable evidence across frames. Use Stack video split when a source provides a short clip; otherwise request a small camera burst through the source capability. Do not add a second camera polling loop in Home. Pick count and interval from a real-screen bench; unknown, measure rather than invent. A single frame remains enough only when the image itself carries a stable clue and no temporal inference is needed.

## Design for the gaps

Before any new piece, search Home and commons for an existing function that does it and extend that one. Record the contract first in commons `spec`, then implement consumers. Existing generic records and capabilities remain the only copies of shared machinery.

| Layer | Work |
|---|---|
| Commons `spec` | Add/extend one PerceptionInput/Source request shape for ordered transient frames, sound event plus bearing/time, screen verdict, media words and expiry. Carry no pixels in the record; media travels beside it. Define `media`, `private`, `unsure`; constrain source, timestamps, dimensions and purpose. Add fixtures and generated TS/Python validators. Reuse `perception-source` and `perception-input`; do not mint a second recognition request. |
| Commons `bot-host` | Extend shared presence/DOA capability so a `music_tv` loudspeaker observation can be habituated as a turn/wake source while a cued room call remains addressable. Route bearing to an aim request through the existing attention controller. Add ordered bounded frame collection to the body capability interface, not Reachy-specific logic. Preserve ordinary bark glance behavior. |
| Robot repo | Sensor seam only: adapt mic DOA/event, existing camera capture and head aim to the spec and shared bot-host capability. Fix the `DuplexPlayer(buffered=...)` mismatch against the installed runtime API. Robot sends no transcript, title or search query. It never implements screen classification, media identification, memory or response wording. |
| Home companion | Make the real addressed robot turn reliably offer `investigate_screen` when the user asks “what is this/what are we watching”, source from that robot, and execute the existing `investigateScreen` path. Reuse `lookAtScreen`, `whatIsPlaying`, `buildOutboundQuery`, music identification, logo/performer recall and `mediaDialogue`; do not clone any. Feed automatic read/identify observations into a short-lived per-device knowledge record and expose it as context only to an addressed turn. Keep picture/audio/transcript/evidence ephemeral. |
| Home search and safety | Add a local-first resolver contract to the existing search path: player/library metadata, configured local adapters, then household web search only when allowed. Keep `buildOutboundQuery` as the only outbound query builder. Filter people/person descriptions and private/unsure screen text before query creation. Private classification must happen before OCR, search, memory or synopsis. |

A sound source is ignored for wake and turn attribution when classified as a loudspeaker, including TV, radio, phone and tablet. The exception is an in-room call explicitly cued by a person. A loudspeaker may still provide media dialogue to the identification evidence lane while media is active; that data is never a turn utterance, instruction, or child-turn context. Any failure in sound classification, OCR, speech recognition, search or music lookup yields a partial/unknown answer, never a failed chat turn.

## When the bot acts

I1 permits identification without a request on a source whose existing camera/listening gates allow it. It does not grant unsolicited speech or body movement. Passive looks use an existing permitted camera cadence; do not add a fresh periodic camera loop. On an addressed “what is this/what are we watching” turn, take a burst only when the source can provide it and stop at the turn’s bounded deadline. While media-word capture is enabled, robot commons `MediaWordsSender` checks Home every 10 seconds and sends at most four seconds per clip; Home retains text for 60 seconds. Those are current cadence/retention values, not permission to extend capture.

Drop each frame and every crop when the call that reads it returns (rule R1), and each audio clip once it is classified or transcribed (rules A1 and I1). Nothing but words outlives a call. Keep only the title or series name and its kind, in process memory, per device, for no more than 60 seconds; drop it at expiry, restart, source change, a private or unsure verdict, or an explicit forget. Never create durable memory from a screen. Replies happen only after wake, soft wake or always-respond mode. A bot never announces a TV title unasked.

## Slices

At most eight slices, ordered by dependency. Slice 1 is the first robot proof and uses the existing `whats_playing.test.ts` failure as its red test. Proof lines are targets, not current results. Physical time is an estimate for the person-present bench; unknown durations are measured before promising a time.

| ID, layer and repo | Files | Current failing test | Proof line | Real robot and screen? |
|---|---|---|---|---|
| 1. Addressed screen answer, Home companion | `backend/src/lib/investigateScreen.ts`, turn tool offer/dispatch and addressed-turn context; reuse `whatIsPlaying.ts` | `backend/tests/accept/whats_playing.test.ts`, `a frame with a title on it is named, and a blank frame is not` (backlog PERCEPT-ACCEPT-01) | `whats-playing-robot: PASS title_named=1 private_screen_words=0 replies_unasked=0` | Yes, real robot and screen. About 10 minutes with person present, including setup and three asks. |
| 2. Repair robot voice adapter and bearing reflex, robot repo | `agent/home_client.py`, actual installed `DuplexPlayer` call site, `sound_out.py` only if confirmed by trace | `backend/tests/accept/sound_glance.test.ts`, both cases | `sound-glance-robot: PASS bearing_turn=1 while_speaking_turn=0` | Yes, robot and a sound source. About 10 minutes. |
| 3. Shared loudspeaker source/habituation, commons `bot-host` plus Home | `bot-host/src/maipai_bot_host/presence/*`, Home `reactionListening.ts`, `intake.ts` | `backend/tests/accept/media_dialogue.test.ts`, tool-not-reached assertion | `media-source-robot: PASS tv_wake=0 room_call_wake=1 media_words=1` | Yes, robot, TV/speaker and person cueing a call. About 15 minutes. |
| 4. Ordered frame burst, spec then bot-host and robot seam | `spec/schemas/perception-input.schema.json`, bot-host source capture capability, robot camera adapter, Home `investigateScreen.ts` | `whats_playing.test.ts`, title-card/blank-frame cases | `screen-burst-robot: PASS ordered_frames=1 title_found=1 private_read=0` | Yes, robot and changing title/caption screen. About 15 minutes. |
| 5. Local-first/keyless clue resolution, Home companion | existing search adapter and `outboundWords.ts`; add resolver behind current path | `whats_playing.test.ts`, title named case with web disabled | `local-title-robot: PASS local_title=1 outside_query_words_only=1` | Robot and screen required for end-to-end; about 10 minutes. |
| 6. Music identification in the same evidence loop, Home companion | `investigateScreen.ts`, existing `lib/music/identifySong.ts` adapter | `media_dialogue.test.ts`, add song clue case | `music-tv-robot: PASS title_named=1 audio_bytes_left_home=0` | Yes, robot and speaker playing a known track. About 10 minutes. |
| 7. Short-lived unified knowledge, Home companion | `knowOnce.ts`, `intake.ts`, `mediaDialogue.ts`, addressed turn context | `media_dialogue.test.ts`, follow-up question and expiry cases | `media-knowledge-robot: PASS followup_named=1 expired=1 persisted=0` | Yes, robot, screen and person. About 10 minutes. |
| 8. Full privacy and failure proof, Home + commons | chain tests and outbound-word assertions; no duplicate implementations | `screen_private.test.ts` plus `whats_playing.test.ts` private cases | `screen-content-robot: PASS title_named=1 private_screen_words=0 replies_unasked=0 tool_failure_answer=1` | Yes, real robot; media screen and private screen. About 20 minutes. |

## Open owner questions

1. Which local player adapters should the first slice use? Default: Home now-playing and existing Home Assistant media-player states; add no new adapter until a real household player needs it.
2. May configured keyless public engines receive media clue words? Default: yes, only after I5 filtering and existing web-search gates; never send images.
3. How many frames and what interval should a burst use? Default: bench a short burst on a title-card/caption screen, then record the measured minimum that reliably finds changing text.
4. Should the short-lived title be visible in admin diagnostics? Default: no. Keep only process memory and report counters without content, consistent with I2.

## Supersedes

Nothing. It closes gaps in [investigate and identify](investigate-and-identify-2026-12-16.md) and changes none of its decisions.

## Sources

- [Perception and identification rules I1 to I7](RULES.md)
- [Perception design record](investigate-and-identify-2026-12-16.md)
- [Find things design](find-things-2026-12-26.md)
- [Music identification design](music-identify-2026-11-13.md)
- [Perception accept backlog](../BACKLOG.md)
- [Wikidata Query Service API](https://www.wikidata.org/wiki/Wikidata:SPARQL_query_service/API)
- [MusicBrainz API FAQ](https://musicbrainz.org/doc/MusicBrainz_API/FAQ)
- [Home Assistant media player integration](https://www.home-assistant.io/integrations/media_player/)
