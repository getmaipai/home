---
title: "One source label per heard line, taken from the room map"
type: reference
audience: developer
status: accepted
date: 2026-12-31
---

Every line a bot hears gets one source label: person, screen, own voice or unknown. One Home module computes it from the room map, live faces and the wake direction. The gate, the screen lookup and the turn record read that label and stop guessing for themselves.

# One source label per heard line, taken from the room map

## Why: the live case

A bot sat 60 cm in front of the owner with a television about 3 m away on its right. Four tries failed: the television's speech took the floor after a wake word, a reply was lost after a hub restart, "what are we watching" photographed the person, and the next try named an unrelated title. The head was aimed in none of eight lookups.

Home had both halves and no link between them.

| Half | Where | What was missing |
|---|---|---|
| The room map | `placeSurvey.ts`, `placeMemory.ts`, `placeRoom.ts`, `placeSighting.ts` | A survey sees screens and then drops them: only counted classes are stored, and `screen` is not one. A television enters the map only when an ordinary picture or a "find the TV" search happens to see it. |
| The source guess | `robotAddressedGate.ts`, `robotSourceEvidence.ts`, `robotTvDirection.ts`, `robotTvLearning.ts` | None reads the map. Each keeps its own idea of where a loudspeaker is. |

Two workarounds shipped the same day: a wake direction rule in the gate (`woke_other_direction`) and `robotScreenLook.ts`, which aims at "the other voice". Both are retired into the label below. The wake direction stays as a cue.

## The label

```ts
type SourceLabel = {
  source: "person" | "screen" | "own_voice" | "unknown";
  thing?: "tv" | "monitor" | "laptop" | "phone";   // only with source "screen", only from the map
  confidence: number;                               // 0 to 1
  evidence: SourceCue[];                            // closed list of tokens, below
  bearingDeg?: number;                              // the line, body frame, left positive
  screenBearingDeg?: number;                        // the matched map screen, same frame
};
```

| Cue token | Meaning | Leans |
|---|---|---|
| `face_at_voice` | A live face sat at the voice in two or more samples (`summarizeEvidence`) | person, strong |
| `wake_direction` | Within 0.4 rad of where the wake word was said, while the wake is open | person |
| `answered_direction` | Within 0.35 rad of the place Home last answered in this conversation | person |
| `voice_person` | A voice heard before with a face at it (`voiceHeardBefore`) | person, weak |
| `map_screen` | Within 20 degrees of a remembered screen bearing for `currentPlace(deviceId)` | screen |
| `looked_empty` | The bot looked at the voice and saw no face (`noFaceAtVoice`) | screen |
| `empty_before` | That place was found empty in two earlier lines | screen |
| `tv_direction` | Matches a calibrated or learned TV direction (`robotTvDirection`) | screen |
| `voice_media` | A voice learned as media (`voiceHeardBefore`) | screen, weak |
| `beam_at_screen` | The strongest microphone beam (v2 evidence) points at a map screen | screen, weak; marks a mixed line |
| `away_from_wake` | More than 0.4 rad from the wake direction while the wake is open | not the waker |
| `self_voice` | The bot's own evidence flags its own playback (v2 `self_voice`) in two samples | own voice |
| `screen_in_line` | A person cue and a map screen share the bearing | none; recorded |
| `no_direction`, `no_map` | The line had no bearing; the bot has no current place or no screen in it | none |

Frames: a `direction` message is radians in the body frame, pi/2 straight ahead. The label converts it to degrees left positive (`90 - rad * 180 / pi`). A map bearing is stored in the place's frame; the body frame value is the stored bearing minus `robotBearingOffset(deviceId)`, as `searchTarget` already does.

## How a line gets its label

The rules run in this order and the first that fits wins.

1. `self_voice` gives `own_voice` (0.9).
2. `face_at_voice` gives `person` (0.9). A map screen on the same bearing adds `screen_in_line` and lowers nothing: a person standing in front of a television is a person.
3. Any screen cue with no person cue gives `screen`, with one exception: `map_screen` alone counts only when the matched thing is a television. A laptop, monitor or phone has a person in front of it by nature, so its bearing needs a second loudspeaker cue (`looked_empty`, `empty_before`, `tv_direction` or `voice_media`); without one the line goes on to rules 5 and 6 with `screen_in_line` recorded. A television anywhere within 20 degrees is matched before a nearer desk screen. Confidence is 0.6 for one cue, 0.8 for two, 0.9 for three or more. `thing` is set only when `map_screen` is among them.
4. `wake_direction` or `answered_direction` with `map_screen` and no camera reading gives `person` (0.55) with `screen_in_line`. The wake word was said from there, and a television rarely says it. A `looked_empty` reading on the same line moves it to rule 3.
5. `wake_direction`, `answered_direction` or `voice_person` alone gives `person` (0.6).
6. Anything else is `unknown` (0.3 with a bearing, 0 without).

| Case | Result |
|---|---|
| Room not surveyed, or the hub restarted (the current place is held in memory) | `no_map` is recorded. The label still works from faces, the wake direction, empty looks and the TV direction. A screen is labeled `screen` with no `thing`. |
| Bot moved | A lift or a set-down starts a survey (the carry watch); its finish replaces the current place and the bearing offset. Until then a map match is one cue and never overrides a face. A map screen that is looked at and not seen loses stability like any landmark. |
| Person in line with a screen | Rule 2 or rule 4. Bearing alone never drops a person. |
| Person at a remembered laptop, monitor or phone | Not `screen` on the map alone (rule 3). A live case on 2027-01-02: a line from a person at a laptop was set aside as `source_screen`. |
| Two sources at once | The chip gives one bearing per reading. The label uses the median for the line and records `beam_at_screen` when the strongest beam disagrees and points at a map screen. A face at the voice still wins. Clean separation is the measurement work of the [near and far voices note](near-far-voices-2026-12-31.md), not this change. |
| Bot with no microphone array | Every line is `unknown` with `no_direction`, and the consumers behave as they do today. |

## How the map gets and keeps screen bearings

| Source | Change |
|---|---|
| Survey | Screen things are stored as landmarks of class `screen` with their bearing. They stay out of place matching (`COUNTED` is unchanged) and are masked before the fingerprint as today. |
| Ordinary pictures | `noteOrdinaryPicture` already records a television the head passes, at most once a minute. Unchanged. |
| The aimed look of "what are we watching" | The picture taken at the screen is also passed to `noteOrdinaryPicture` with the aim's pose, so a look that finds the screen corrects its bearing. |
| A fresh look | When three lines in 60 seconds are `unknown` or `screen` without `map_screen` from one bearing, and the bot is idle, Home asks for one aimed picture there (rule I9). The picture goes through `noteOrdinaryPicture`. Once per bearing per 10 minutes. Only with `robot.vision` at `continual`, never on a bot assigned to a minor or a guest, never in quiet hours, and never while the bot is held or lying down. |

One reader, `rememberedScreens(placeId)`, returns every landmark whose canonical label is a screen kind, whatever class stored it. A monitor keeps its own kind (`computer monitor`); it was folded into `tv` before 2027-01-02. Records stored that way stay as they are: a later look that sees a monitor within 25 degrees and no television there stops the old `tv` record counting. A television and a monitor are trusted while the place is current. A laptop or phone is trusted for two hours after its last sighting. Nothing shown on a screen is kept (rule P1). An admin sees and forgets screen landmarks on the Places page like any other thing (rule P6).

## Who owns the label and who reads it

`backend/src/lib/robotSourceLabel.ts` owns the label and all the state behind it, per bot, in memory: the wake direction, the answered direction, the empty-place tally (moved from the gate) and the last 60 seconds of labeled bearings. No other module decides what a sound came from.

What follows a settled label without deciding anything (marking media heard, the fresh look and its limits) is in `backend/src/lib/robotSourceFollow.ts`, called once per line from the voice route. A line the television drop takes on its words rather than its place carries the verdict `tv_content`.

| Consumer | Reads | Change |
|---|---|---|
| Floor after a wake (`robotAddressedGate.ts`) | `source`, `away_from_wake` | A `screen` or `own_voice` line, or an `unknown` line away from the wake, is passed over with reason `source_screen`, `source_own_voice` or `source_unknown`, and the wake stays open. A `person` line away from the wake is judged as usual and does not spend the wake. `woke_other_direction` and `WAKE_DIRECTION_RAD` are removed from the gate. |
| Follow-ups and the judge (`robotAddressed.ts`) | `source` | `loudspeakerSuspected` is `source === "screen"`. The gate no longer keeps its own tally. |
| TV drop (`robotTvDirection.ts`) | `source` | `tvDirectionDropForTurn` takes the label in place of its own direction match. Safety, crisis, the enrolled voice and the wake phrase still come first. The learner and the calibration phrases stay, as inputs to the label. |
| Talking over a reply | `source` | A line over a reply goes through the same gate; a `screen` line never interrupts. |
| "What are we watching" (`investigateScreen.ts`) | `screenToLookAt(deviceId)` | Aim at the screen that last spoke, else the map's television, else the bearing most non-person lines came from, then take one picture and run `investigate`. With none of these, say the bot cannot see a screen from here. `robotScreenLook.ts` is deleted; the aim seam moves to `findAim.ts`. |
| Reaction listening (`mediaDialogue.ts`) | `source` | A `screen` line marks media as heard for that bot, so dialogue clips may be requested for a title. Only with following reactions on and `device.ambient` at `continual` (rule I1); the words stay in memory for 60 seconds and never reach a child's turn. |
| Memory (design only, not built here) | `source`, `evidence` | Heard speech may become a memory only when the label is `person` with `face_at_voice`, or the bot's name was said and a second cue agrees, such as the remark fitting what is playing. |

Safety comes before every source decision. A line with a safety or crisis signal never reaches the label's consumers: the safety pass in `tvDirectionDropForTurn` admits it first, as today, and an enrolled voice or the wake phrase also admits a line before any source drop. A child out of the camera's view who says something that matters is therefore never dropped as a screen.

The bot side needs nothing new. `wake_rad`, `direction`, `evidence` and the `aim` command already exist and are bot-neutral; a bot without them gets `unknown` labels.

## After a restart, and when there is no map

Added 2027-01-01 after the first live test. The hub had restarted since the bot's last look-around, so the bot had no current room, every line read `cue:no_map`, and a "what are we watching" turn ended at `aim:none`.

| Case | What Home does |
|---|---|
| The hub restarts | The current room of a bot is held in memory. On the first read after a restart, `placeRoom.ts` reads it back once from the stored thing records: the place this bot's own looks last added to, when that was within 24 hours. No new record is stored for it. A bot that looked around before the restart has its map again before its first line. |
| Which way the bot faces after a restart | Also held in memory, and not in the records. A place read back is marked unchecked and read as last stored. The first look that finds two things where the records have them works out the facing again (`lookedAt` in `placeSighting.ts`) and clears the mark. Until then a look writes nothing to that room, so a bot moved while the hub was down cannot change the wrong room's records. The bot's own look-around after a carry does the same, as before. |
| A screen question with no screen to turn to | `pictureOfScreen` looks around: up to five aimed pictures at 0, 60 right, 60 left, 110 right and 110 left, stopping at the first that shows a television, monitor or laptop. That picture answers the question. At most 40 seconds in all. |
| The map's screen is not where the map says | The aimed picture is checked. When it shows no screen, the same look-around runs, skipping directions already looked at. |
| What a look-around teaches | A found screen goes to the room's records when the bot has a room (as an ordinary picture does), and to the label's own memory for two hours either way (`sawScreen`), so the next line from there reads `map_screen` and the next question turns straight to it. |

The look-around uses the `aim` command every body already answers, so nothing changes on a bot. It runs only for a question a person asked, only when the bot's camera setting is not `none`, and never for a bot whose camera shape Home does not know (such a bot keeps the old behavior: one picture, no checking). A bot that is held or lying down refuses the aim itself. The turn record gains `aim:look_around`, then `aim:found_screen` or `aim:no_screen_found`.

### A sleep request with no map

In the same live test the owner said "go to sleep" inside the open conversation. With no map and no direction on the line, the television's talk counted as nearby unanswered speech, the judge was unsure, and the line was set aside: the bot could not be sent to sleep by voice. A sleep request is one of four fixed phrasings. On a live line it now passes the gate without the judge (`sleepAsked` in `duplexDeps.ts`, reason `sleep_request`), unless the line's source is `screen` or `own_voice`, or the bot's sleep-on-request setting is off. A missing map never makes this worse: `unknown` passes.

### A map that cannot heal while a screen plays

Found live on 2027-01-01. R4 is built; R5 is open. The bot's own look-around stops the moment anyone speaks, and a television counts as someone, so in a room with a screen on it sends zero to three pictures and the map stays missing. Head moves that time out end the same way, silently. Two slices:

| Slice | Where | What |
|---|---|---|
| R4 (built) | Home, `robotRoomLook.ts` | When a connected bot has no room, or an unchecked one, and a line is heard that the bot does not answer, Home runs the look-around itself: five aimed pictures (0, 60 right, 60 left, 110 right, 110 left) fed to the survey it already has. Home knows each line's source, so only a line the bot answers stops it; what was taken is then dropped. A room Home has never seen takes two looks that agree, the second a minute after the first; after that, one try per bot in ten minutes. It is a look nobody asked for: rule I9's limits apply (camera on all the time, an adult household member's bot, not in quiet hours, and a held bot refuses the aim). |
| R5 (open) | `bot-host` in commons, then each body | The bot's own look-around stops only for a wake or an answered line, and three head moves that time out are reported to Home as a fault on the bot's health, not as an empty survey. |

## The turn record

The label is written into the turn trace that `robotTurnTrace.ts` already keeps (`diagnostics/robot-turns.txt` and `.json`, beside the install, readable by the hub computer's admin accounts without root). There is no second file. It follows the existing switch `diagnostics.turn_trace` and its limits: 100 turns, 24 hours, deleted when switched off.

Each entry is a stage from the spec's closed list with one machine token as its reason:

| Stage | Tokens | Says |
|---|---|---|
| `addressed` or `not_addressed` | the gate's reason, for example `woke`, `source_screen` | The verdict and why (already recorded today) |
| same stage | `src:person`, `src:screen`, `src:own_voice`, `src:unknown` | The label |
| same stage | one `cue:<token>` per cue, for example `cue:map_screen` | The evidence used |
| `robot_action` | `aim:screen_spoke`, `aim:map_screen`, `aim:other_voice`, `aim:none`, then `aim:picture` or `aim:no_picture`, then for a look-around `aim:look_around` and `aim:found_screen` or `aim:no_screen_found` | Whether the head was aimed for a screen lookup, why there, and whether a picture came back |
| `robot_action` | `screen:media`, `screen:private`, `screen:unsure`, and `title:named`, `title:guess`, `title:none` with one `basis:<token>` each | What the lookup saw and how sure the title is |

The trace holds no bearing, yaw, confidence number or screen kind: a bearing is a sensor reading (rules A1, I2) and a screen kind is a place label (rule P2). Writing degrees would need a rule change, which is the owner's call. The architect ruled this on 2026-12-31.

## Glancing at the television

A bot that answers from what it knows is on the television looks at it, as a person asked about it would. When a spoken reply starts on a turn that was handed what is on the screen, Home sends one `aim` at the room map's television with a 3 second hold, which the bot lets go of itself. At most once per turn. Nothing is sent to a bot with no head (no geometry), no current room, no remembered television or its camera off, because every aim takes a picture; that picture is not awaited and is dropped. No words in the question are matched: the turn's own use of the screen decides. What counts: the identified title (`media-title`), the heard television words (`media-heard`), a house player's title (`now-playing`), a song heard in the room (`heard-song`), a title from `song_name` or from `media` `now_playing`, and `investigate_screen` when it did not turn the head. Home's own music player does not count. A tool result about the screen in this turn (`song_name`, `investigate_screen` without an aim, `media`) always glances. The items that only ride along (`media-title`, `media-heard`, `now-playing`, `heard-song`) last across turns, so they glance at most once per bot in 120 seconds. The turn record gains `aim:glance`.

## Naming a title

`investigate` returns an evidence level with its synopsis, and the answer follows the level.

| Level | Needs | The bot says |
|---|---|---|
| `named` | The player's own now-playing title, or an identified song, or a found picture that matches the still, or a title read on the screen or heard in the dialogue that also appears in a search result title | The title and the short synopsis |
| `guess` | Exactly one search result title supported by one heard or read clue | "It might be X, but I am not sure." |
| `none` | Anything less, including a picture with no screen in it | "I can't tell what is playing." with what it can see, and any words it read said as "The screen reads: ...", never as a title |

The synopsis model is told the level and may name a title only at `named` or `guess`. Ratings and search gates apply to what is fetched and said, as for any lookup (rule I6).

## Slices

Each lands alone with a test that fails first. "Route" means the test drives `createDuplexSocket` with `makeDuplexDeps`, the real voice route.

| ID | Change | Failing-first test |
|---|---|---|
| S1 | Screens kept by a survey; `rememberedScreens` | `placeScreens.test.ts`: a surveyed television is returned with its bearing |
| S2 | `robotSourceLabel.ts` with the rules above | `robotSourceLabel.test.ts`: each row of the cases table |
| S3 | The gate and the TV drop read the label; `woke_other_direction` removed | Route replay `tests/sourceLabelReplay.test.ts`: person ahead, television on the right talking first and over the person; only the person's lines reach the turn |
| S4 | The turn record | Route test: the trace of a turn holds the label, cue and verdict tokens and no bearing; a crisis line from a screen's bearing still reaches the turn |
| S5 | "What are we watching" aims by the label; `robotScreenLook.ts` deleted; title evidence levels | `investigateScreenAim.test.ts` and the levels table; the accept test `whats_playing.test.ts` still passes |
| S6 | Screen lines mark media heard; the fresh look | Route test for each |

## Rules this touches

No rule changes. P1 allows a bearing record per thing and forbids only what a screen shows; screen landmarks are encrypted like every landmark (P2). The trace gains tokens only. The fresh look moves the head under I9 with its limits. Replies still need a wake, a follow-up window or the name. Architect verdict, 2026-12-31: approved with the four changes now in this note (trace tokens in place of a new file, no bearings or screen kind on disk, safety first, the I9, I1 and I6 limits).

## Supersedes

The wake direction rule and `robotScreenLook.ts` of 2026-12-31, and slice 3 of [screen content from a robot](screen-content-identify-2026-12-31.md), which this note builds as the label.
