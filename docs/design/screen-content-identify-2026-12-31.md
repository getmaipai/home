---
title: "Make screen content identification work from a robot"
type: reference
audience: developer
status: proposed
date: 2026-12-31
---

Home's screen path works in accept tests: a robot glances at a sound and an addressed "what are we watching" reads the screen and names the title. Missing: a real robot proof, a frame burst, music, a local-first search and a short-lived title.

# Make screen content identification work from a robot

## The chain

Statuses were first recorded against an out-of-date robot test environment and corrected the same day (see the next section). "Accept test passes" means the real Home turn runtime and the real robot client ran against a stand-in robot body; it is not proof on physical hardware.

| Link | Implementation | Test | Status |
|---|---|---|---|
| A sound is heard and its bearing known | Robot `agent/home_client.py` sound path (`bearing_live`, `_sudden_sound`) | `backend/tests/accept/sound_glance.test.ts`, 2 of 2 pass | Accept test passes; not yet run on a real robot |
| The bot turns to it | Robot `head_target_deg` and the sound reflex; commons `bot-host` `presence/attention.py`, `presence/doa.py` | `sound_glance.test.ts` | Accept test passes; not yet run on a real robot |
| The source is classed as a screen or loudspeaker | Home `hearStack.ts` (`classifyWindow`), `perception/reactionListening.ts`; robot `loudspeaker` state | None end to end | Designed only: no test joins camera and sound into one source verdict |
| Its speech is kept out of turns and wake | Commons `bot-host/speech/media_words.py`, Home `reactionListening.ts`, `mediaDialogue.ts`; the person gate of the [near and far voices note](near-far-voices-2026-12-31.md) | `backend/tests/accept/media_dialogue.test.ts`, 1 of 1 passes | Media words proven; "TV speech cannot wake or enter a turn" is proven only on fixtures |
| Frames of the screen are captured | Home `robotVision.ts` (`pictureOnce`), `/api/devices/me/vision`, `investigateScreen.ts` | `backend/tests/accept/whats_playing.test.ts`, 3 of 3 pass | Accept test passes with one still; no ordered burst |
| The screen is read | Home `perception/privateScreen.ts` (`lookAtScreen`), `investigateScreen.ts` (`readText`), `logoMemory.ts`, `performer.ts`; Stack `POST /v1/images/text/read` | `whats_playing`, `screen_private` (2 of 2), `identify_thing` (6 of 6), `logo_memory` (2 of 2), `performer_recall` (3 of 3) | Accept tests pass; not yet run on a real robot and a real TV |
| The playing audio is transcribed as media words | `investigateScreen.ts` (`requestDialogueClip`, `transcribeAudioClip`), `mediaDialogue.ts` (60 seconds, in memory) | `media_dialogue.test.ts` | Accept test passes; not yet run on a real robot |
| Music is identified | `lib/music/identifySong.ts`; not called from `investigateScreen.ts` | None for a TV stream | Missing link |
| A search turns clues into a title | `investigateScreen.ts` calls `householdSearch({webOnly:true})` through `buildOutboundQuery` | `whats_playing.test.ts` title case | Accept test passes; no local-first step |
| The answer is held as short-lived knowledge | `mediaDialogue.ts` holds media words only; no title record for a follow-up question | None | Designed only |
| It is said when a person asks | `investigate_screen` tool in the turn machine | `whats_playing.test.ts`, `media_dialogue.test.ts` | Accept tests pass; not yet run on a real robot |
| Private screens are never read out or searched | `privateScreen.ts` classifies first; `outboundWords.ts` rejects private evidence | `screen_private.test.ts`, `identify_thing.test.ts` | Built and proven |

## Failing tests and the root cause

On the first run `whats_playing`, `sound_glance` and `media_dialogue` failed, with symptoms that looked like three product faults: the model never called `investigate_screen`, the screen reader route was never reached, and the robot client died with `DuplexPlayer.__init__() got an unexpected keyword argument 'buffered'`.

There was one cause and it was not in the product. The accept tests run the robot code from `origin/main` of the standard robot checkout inside that checkout's Python environment. The environment held shared package `maipai-bot-host` 0.130.0 while the landed robot code pinned 0.133.0. The robot client stopped at start, so no robot turn ever reached Home, and every later assertion failed. The environment check (`backend/tests/accept/robotVenv.ts`) only tried two imports, which still worked against the old package.

After `uv sync` in the robot checkout's `host/` the same three files pass: `sound_glance` 2 of 2, `whats_playing` 3 of 3, `media_dialogue` 1 of 1.

The fix for the cause, in this change: `checkRobotVenv` now compares the installed shared package with the version the robot code pins and fails at once with "The reachy venv is stale: run uv sync in reachy-mini/host. (installed maipai-bot-host 0.130.0, the robot code pins 0.133.0)". Tests: `backend/tests/accept/robotVenv.test.ts`.

Backlog row PERCEPT-ACCEPT-01 lists `whats_playing` as failing on main; with a current environment it passes. Its two voice tests were not rerun here. ACCEPT-ISOLATION-01 (files failing only when they share one process) was not tested. FIND-01 stays open: it is about aiming at a named thing and does not gate "what are we watching".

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
| Robot repo | Sensor seam only: adapt mic DOA/event, existing camera capture and head aim to the spec and shared bot-host capability. Robot sends no transcript, title or search query. It never implements screen classification, media identification, memory or response wording. |
| Home companion | Make the real addressed robot turn reliably offer `investigate_screen` when the user asks “what is this/what are we watching”, source from that robot, and execute the existing `investigateScreen` path. Reuse `lookAtScreen`, `whatIsPlaying`, `buildOutboundQuery`, music identification, logo/performer recall and `mediaDialogue`; do not clone any. Feed automatic read/identify observations into a short-lived per-device knowledge record and expose it as context only to an addressed turn. Keep picture/audio/transcript/evidence ephemeral. |
| Home search and safety | Add a local-first resolver contract to the existing search path: player/library metadata, configured local adapters, then household web search only when allowed. Keep `buildOutboundQuery` as the only outbound query builder. Filter people/person descriptions and private/unsure screen text before query creation. Private classification must happen before OCR, search, memory or synopsis. |

A sound source is ignored for wake and turn attribution when classified as a loudspeaker, including TV, radio, phone and tablet. The exception is an in-room call explicitly cued by a person. A loudspeaker may still provide media dialogue to the identification evidence lane while media is active; that data is never a turn utterance, instruction, or child-turn context. Any failure in sound classification, OCR, speech recognition, search or music lookup yields a partial/unknown answer, never a failed chat turn.

## When the bot acts

I1 permits identification without a request on a source whose existing camera/listening gates allow it. It does not grant unsolicited speech or body movement. Passive looks use an existing permitted camera cadence; do not add a fresh periodic camera loop. On an addressed “what is this/what are we watching” turn, take a burst only when the source can provide it and stop at the turn’s bounded deadline. While media-word capture is enabled, robot commons `MediaWordsSender` checks Home every 10 seconds and sends at most four seconds per clip; Home retains text for 60 seconds. Those are current cadence/retention values, not permission to extend capture.

Drop each frame and every crop when the call that reads it returns (rule R1), and each audio clip once it is classified or transcribed (rules A1 and I1). Nothing but words outlives a call. Keep only the title or series name and its kind, in process memory, per device, for no more than 60 seconds; drop it at expiry, restart, source change, a private or unsure verdict, or an explicit forget. Never create durable memory from a screen. Replies happen only after wake, soft wake or always-respond mode. A bot never announces a TV title unasked.

## Slices

At most eight slices, ordered by dependency. Slice 1 is the first robot proof. Proof lines are targets, not current results. Physical time is an estimate for the person-present bench; unknown durations are measured before promising a time.

| ID, layer and repo | Files | Current failing test | Proof line | Real robot and screen? |
|---|---|---|---|---|
| 1. Real robot proof of the addressed screen answer, Home and robot | No code expected; a fix only for what the run shows. Reuse `investigateScreen.ts`, `whatIsPlaying.ts` | On a real robot and a real TV: no recorded run exists (backlog PERCEPT-ACCEPT-01 covers the stand-in run) | `whats-playing-robot: PASS title_named=1 private_screen_words=0 replies_unasked=0` | Yes, real robot and screen. About 10 minutes with a person present, three asks. |
| 2. The test environment names its own staleness, Home (done with this note) | `backend/tests/accept/robotVenv.ts`, `robotProcess.ts` | `backend/tests/accept/robotVenv.test.ts`, the version mismatch case | `robot-venv-guard: PASS stale_named=1 current_passes=1` | No. |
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
