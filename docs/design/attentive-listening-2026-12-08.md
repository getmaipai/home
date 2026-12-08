# Attentive listening: a robot with no wake word that keeps quiet (2026-12-08)

Decision record for ATTENTIVE-01. Evidence: [data-scratch/reachy-attentive/CHAT-TEST.md](../../data-scratch/reachy-attentive/CHAT-TEST.md) (chat answered the question well in general terms but knew nothing of what MaiPai already does).

## What it is

A robot (Reachy Mini, Pi build, StackChan) with "Listen without a wake word" on answers when someone looks at it and talks to it. It stays silent when people talk to each other, when a TV or music plays, in quiet hours, right after it spoke, and for anyone who switched "may address me" off.

## One place for each part (no duplicates)

| Part | Where it already lives | What this adds |
|---|---|---|
| Quiet hours | `household.quiet_hours.*`, `person.quiet_hours.*`, `quietHours()` in `lib/notifications.ts` | reused as is |
| Media playing, call in progress | `lib/sceneAutoStates.ts` (`mediaPlaying`, `callInProgress`) | reused as is |
| Follow-up window | `robot.follow_up.seconds` (the bot's roster rule, FOLLOWUP-01) | read here for the hub's answer |
| May this person be addressed | `person.robot.may_address` | read here |
| Age gates | the turn itself (RULES: age and surface gates outrank everything) | an allowed utterance still runs the full turn; the gate only makes the robot quieter. A child or an unrecognized voice always needs the strict "facing me" test |
| Sensing (face direction, distance, side talk, media sound) | the robot (bot repo); nothing is sent but one small frame | the frame shape, below |
| The decision | new `lib/attentiveListening.ts`, one pure function `decideAttention` | |
| Settings | new `robot.attentive.*` (device scope, `robotAttentiveKeys.ts`) | three keys: on or off, who counts, pause after it talks |

## The frame and the answer

`POST /api/devices/me/attention` (robot session only). Body: `facing` (toward, away, unknown), `distance_m`, `face_count`, `speaker_person_id`, `side_talk`, `media_audio`, `robot_speaking`, and `spoke: true` after the robot finishes talking. Answer: `{ speak, reason }`, the reason one of off, robot_speaking, in_call, quiet_hours, media, not_allowed, side_talk, cooling_down, not_addressed, addressed, follow_up. No audio and no picture is sent; the only memory is when this robot last spoke, in process memory.

## Order of the decision

Off, robot speaking, call, quiet hours, media, may-address: each is silence. Then the follow-up window (a reply right after it spoke counts for the person it spoke to unless they turned away), then the pause, then side talk, then the addressee test (`facing_me` default: facing and within 2.5 m; `facing_or_close`; `anyone_near`).

## Reachy Mini

The Mini's camera (`media.get_frame()`) and its mic array feed the bot's own face-direction and direction-of-arrival code (BODY-03); the bot posts the frame and obeys the answer. The robot stays complete without a hub: with no hub it keeps its local rule and the wake word.

## Not in this slice (ATTENTIVE-02, bot repo)

The bot posting frames and a local fallback gate; a per-room preset (a robot is one room, so the device settings are the per-room tuning). No rule in RULES.md changes.
