---
title: "Attention and the body: sounds, scanning and where a robot looks (design, 2026-12-15)"
type: reference
audience: developer
---
A robot turns toward sounds that matter, scans the room and, watches what is interesting the way company in a room does. Home decides what matters and who is told; one shared scorer on the robot picks where to look. The sound and scan parts are decided (rule A5) and rule I9 allows natural attention; nothing is built.

Design note, never published. Status: sections 1 to 4 decided by the owner 2026-12-15, with rule A5 in [RULES.md](RULES.md); sections 6 to 8 added 2026-12-17 and allowed by rules I9 and I10, not built; reviewed against the code and restructured 2026-12-17. Build order and proofs: [perception delivery plan](../plans/perception-delivery-2026-12-17.md). Behavior (modes chosen, speaking, scenarios): [companion presence](companion-presence-2026-12-17.md).

## 1. Sounds and what each one does

The Stack's `POST /v1/audio/events` takes at most 4 s of mono audio, keeps it only in memory and returns typed events from 12 classes at a 0.5 threshold. The threshold is not yet benched (`SCENE-SOUND-BENCH-01`). Speech and the robot's name are not sound classes: they come from voice activity and the wake word. The microphone chip's direction reading says where a sound came from. It cannot tell front from back.

| Priority | Heard | Robot does | Home does | Rule state |
|---|---|---|---|---|
| 1 Safety | smoke_alarm, siren, glass_breaking, shouting | wakes if asleep, looks toward it, holds 5 s | sends each owner one notice: "Something may be wrong, check the room." | A5 |
| 2 People | speech, own name | turns toward it, stops on a face | the existing speak gate decides whether to answer | built in part (speaker search) |
| 2 People | doorbell, door_knock | one slow look, no spoken line | nothing | A5 |
| 3 Care | baby_crying | looks toward it | notice | not in A5; allowed by I15 |
| 4 Pets | dog_barking, cat | looks once | nothing kept | not in A5; allowed by I9 |
| 5 Other | appliance_beep, water_running, music_tv | ignores | music_tv marks the direction as a loudspeaker ([hear over media](hear-over-media-2026-12-15.md)) | allowed |

A higher priority interrupts a lower one. One look per class per direction per 15 s, so a barking dog does not swing the head all afternoon.

## 2. The scan

When nothing holds attention the robot may look around: a slow, eased sweep of body and head, stopping on a face.

- Speed comes from the motion gate and governor, never faster than they allow.
- At most once per 15 s. Never while a speaker, the chat app or a call is active. Never while the robot is held or lying down.
- After 20 s with no sound and no face, the head returns to center and stays.
- No looks and no scans inside quiet hours. Safety sounds are excluded from that.

## 3. Who decides

| Layer | Does |
|---|---|
| Stack | tags sounds and pictures; returns facts and keeps nothing |
| Home | ranks the facts (section 1), applies the household's rules (quiet hours, who is told, child and guest gates) and sends short commands: `look_at(bearing, hold_s)`, `scan(path)`, `recenter`, and an attention profile |
| Shared scorer (commons `bot-host`) | picks where to look from positions, movement and sound direction, using the profile; runs on the robot because it must react in under half a second |
| Robot body | moves inside its own safety limits and sends facts: bearing, faces, evidence. It classifies no sound and stores no audio |

An earlier draft said the robot decides nothing, then put the attention choice on the robot. Both hold once split this way: Home owns meaning and permission, the robot owns the reflex. With no Home, the scorer runs on its default profile.

## 4. Safety sounds and the owner's decisions

Decided by the owner on 2026-12-15 and written into rule A5:

1. Smoke alarm, siren, glass break and shouting are alert only. The wording is fixed and makes no detection or safety claim. The home's smoke alarm stays the detector.
2. A sleeping robot wakes for safety sounds only.
3. Owners are told, nobody else.
4. A doorbell or knock gets one slow look and no spoken line.
5. Quiet hours default to 22:00 to 07:00, per home and per robot.

The event never reaches the safety-alarm module, which only a real sensor uses (A3, decision 17). No class, score or bearing is stored (A1). A child's device or a guest never enables listening (A2).

Architect verdicts, 2026-12-15: ATTENTIVE-03 fits A5 once the baby and pet rows are cut, as the table above marks. ATTENTIVE-04 (voice cue) is approved under A6 and A2.

## 5. What exists today

Checked on `origin/main`, 2026-12-17. The robot's kit moved from `spark/` to `agent/` in reachy-mini.

| Piece | State |
|---|---|
| Face following, speaker search, recenter after 20 s, a wake scan | built in `agent/home_body.py` |
| Scans | the `scan` command exists; the shipped example settings turn scanning off (`AGENT_SCAN=0`) because the search moved too fast before the speed governor |
| Motion gate, governor, handling watch (held or lying down) | built |
| `look_at_speaker` from Home | built |
| `look_at(bearing)`, `scan(path)`, `recenter` from Home | not built (ATTENTIVE-03) |
| The A5 notice | not built. Today's sound notice goes to all adults and reads "{label} heard by {device}", which names the class |
| Hearing while no conversation is open | not built. Home classifies sound only while the voice socket is open |
| An attention scorer | two exist: `presence/attention.py` in `bot-host` (used by MaiPai Local) and the kit's own steering. Section 6 keeps one |
| Quiet hours | `household.quiet_hours` exists with a 21:00 default; the per-robot override and the 22:00 default are not built |

The stored sound notice needs an architect check against A1, which says no class is written to disk.

## 6. Natural attention

Proposed. The owner's ask (2026-12-17): the robot behaves like company in the room. It watches what is interesting, loses interest in what is not changing and comes back when something happens.

The story it must pass:

| What happens | The robot |
|---|---|
| You sit down and look at it | looks at you |
| You settle, facing the TV, sound coming from there | drifts to the TV |
| You move a lot or make a noise | looks back at you |
| You settle again | returns to the TV |
| The dog walks in | turns and follows the dog |
| The dog lies down and chews a bone | goes back to the TV |

One thing holds attention at a time. Each candidate (a person, a pet, a screen, a sound direction) has an interest score.

- **Start value by kind.** Someone talking to the robot is highest, then a moving person or pet, then a playing screen, then a still person or pet.
- **Change raises it.** New in the room, coming closer, moving faster, a new sound from that direction.
- **Sameness lowers it.** The longer nothing changes, the less interesting it gets. This is why a chewing dog loses to the TV.
- **Who is talking.** Lip movement and sound direction together pick the speaker.
- **Where people look.** A person's head direction adds to that direction's score.
- **No twitching.** A new target must beat the current one by a margin, and each gets a minimum look of a few seconds.
- **Interrupts.** The robot's name, speech to it and safety sounds win at once.

It should look alive: a small glance before a full turn, slow eased moves inside the motion gate and a check back on the person now and then. It never speaks because of what it is watching; speaking is the companion's choice.

Following a face and searching for a speaker exist today. Drifting to a screen, a pet or movement is new unasked movement, which I1 and A5 do not allow. That part is allowed by I9, within its limits. All values are first values, tuned on recorded traces.

## 7. Modes

One scorer, several modes. A mode is only a set of values (what counts, how fast interest fades, how long to stay, where to rest), defined once in commons `spec`. There is no second attention system.

| Mode | Looks for | Fades with sameness | Rests on | Default for |
|---|---|---|---|---|
| Company | people, pets, screens | yes, quickly | the person | a robot |
| Watch | large movement, zones, people arriving | not for people | a set home view | a PTZ camera |
| Viewing | the screen | no | the screen | "watch this with me" |
| Find | one named thing, sweeping | not used | home, when found or given up | an ask |
| Quiet | sound direction only | not used | center | quiet hours (A5) |

The source sets the default. A person can ask for a mode ("keep watch"), and the companion and the household's scenario choose among the modes an admin allows. Safety sounds behave the same in every mode. A fixed camera uses the same modes without the movement.

For a PTZ camera, try Frigate's own tracking first, so Home writes no tracking code. It is unasked camera movement, so it needs I9 turned on.

## 8. What runs on the robot and what runs in Home

A job runs on the robot when it must react in under half a second, runs all the time, or works from data that should stay on the robot. It runs in Home when it needs a large model, household memory or the web.

| Job | Robot | Home |
|---|---|---|
| Motion, sound direction, attention choice, movement limits | yes | no |
| Face finding (YuNet), following | yes, built | no |
| Wake word | yes, built | no |
| Person, pet and screen detection, tracking | to be benched | no |
| Sound class, speech to text | no | yes |
| Who someone is, what a thing is, titles, logos, reading | no | yes |
| Memory, search, rules, who is told | no | yes |

Home cannot drive the fast loop from video: R1 allows one picture at a time. So the robot chooses where to look, and Home names things from single pictures.

The robot's computer is a Raspberry Pi Compute Module 4: four Cortex-A72 cores at 1.5 GHz. The stock-robot notes in reachy-mini measured about 2.5 cores and 2.4 GB of memory free with the chat app awake, and warn that a second heavy process competes with the 60 Hz movement loop. An earlier figure here, 58% idle, had no source and is removed.

Detection on the robot is unproven. One published test ran YOLOX nano at 7 frames a second on a Pi 4, but that board was likely overclocked and the figure covers the model alone. Bench before building: YOLOX nano at 320 pixels, on the robot, chat app running. Pass is at least 3 frames a second on no more than one core, with no throttling and no dropped movement frames. If it fails, the first version follows faces, movement and sound direction only.

## 9. Testing without a person

- Replay traces: a list of (time, class, bearing, positions) events fed to Home's ranking and to the scorer. The expected command list is the test.
- Synthetic sounds: files generated from the Stack's fixture classes. Nothing is played aloud.
- Failing-first tests: a smoke alarm beats speech; a dog bark never turns the head twice in 15 s; no scan while the speaker is active; the scan stops on a face; recenter at 20 s; the section 6 story.
- Proof on the robot comes last and needs a person in the room.

## 10. Prior art: the Reachy Mini app store

Surveyed 2026-12-17: 732 apps screened by script, 40 read in part, none run. Numbers are each author's own and unchecked. An app with no license gives ideas only, no code.

| Take | From | License |
|---|---|---|
| Lip movement (weight .65) with sound direction (.35), 1 s of evidence, 2 s minimum look, capped turn speed | [look_whos_talking](https://huggingface.co/spaces/EryriLabs/look_whos_talking) | MIT |
| Interest that decays: a face settles after 90 s, curiosity fades over 180 s | [desk_pet_bird](https://huggingface.co/spaces/Ramadurga/desk_pet_bird) | none |
| Pet detection every 2 s, a remark about the cat at most every 10 minutes | [k3-droid](https://huggingface.co/spaces/Polkat/k3-droid), [reachy_cat](https://huggingface.co/spaces/bubenkoff/reachy_cat) | Apache 2.0, MIT |
| A noise floor that falls fast and rises slowly | [reachy-on-watch](https://huggingface.co/spaces/Anne-Charlotte/reachy-on-watch) | none |
| Cry and danger checks that skip the language model on the way to an alert | [baby-reachy-mini-companion](https://huggingface.co/spaces/ravediamond/baby-reachy-mini-companion) | Apache 2.0 |
| Actions from body landmarks in about 50 ms; small vision models scored at chance | [focus_buddy](https://huggingface.co/spaces/idormoy/focus_buddy) | Apache 2.0 |
| One owner of the robot's pose at 50 Hz | [YRobot](https://huggingface.co/spaces/thomas-yanxin/YRobot) | Apache 2.0 |

The screening found no dementia mode, no real fall or sleep detection, no logo or TV recognition and no single attention system across modes.

## Supersedes

Nothing. It extends [scene awareness](scene-awareness-2026-11-13.md) (decision 17: sound is a hint, never a safety input). The scenario, brain and "how a person is" sections that were here moved to [companion presence](companion-presence-2026-12-17.md).
