---
title: "Robot attends to sounds and scans the room (design, 2026-12-15)"
type: reference
audience: developer
---
The robot should turn toward sounds that matter and scan the room, not face a corner. Home ranks the Stack's 12 sound classes and decides; the robot only moves and sends facts. Safety sounds are alert-only. Owner decisions are in section 7; rule A5 (section 8) is in RULES.md and natural attention (section 9) is a proposal; nothing is built.

Design note, never published. Status: decided by the owner 2026-12-15 (relayed by the coordinator session); rule A5 is in RULES.md. Sections 9 to 14, added 2026-12-17, are not approved.

## 1. Sounds and what each one does

The Stack's `POST /v1/audio/events` (at most 4 s of mono audio, kept only in memory, threshold 0.5, not yet benched: `SCENE-SOUND-BENCH-01`) returns one of 12 classes. Home's `hearStack.ts` calls it today. The chip's direction reading says where the sound came from.

| Priority | Classes | Robot does | Home does |
|---|---|---|---|
| 1 Safety | smoke_alarm, siren, glass_breaking, shouting | Look toward the sound, hold 5 s | Notify owners only: "Something may be wrong, check the room." No claim about fire. Uses the existing hint path (`house.sound_event`), never the safety-alarm path |
| 2 People | speech (voice activity), own name, doorbell, door_knock | Turn toward it, stop on a face (doorbell and knock: one slow look, no spoken line) | Existing speak gate decides whether to answer |
| 3 Care | baby_crying | Look toward it | Notify owners only |
| 4 Pets | dog_barking, cat | Look once, no notice | Nothing kept (rule A1: no class on disk) |
| 5 Other | appliance_beep, water_running, music_tv | Ignore | music_tv also marks the direction as a loudspeaker (feeds [hear-over-media](hear-over-media-2026-12-15.md)) |

A higher priority interrupts a lower one. One look per class per direction per 15 s, so a barking dog does not swing the head all afternoon.

## 2. The scan

When nothing holds attention the robot may look around: a slow, eased sweep of body and head across the room, and a stop when a face is found (the existing `search` finds faces).
- Speed comes from the motion gate (the handling-watch and head limits already in `spark/`), never faster than it allows.
- At most once per 15 s. Never while a speaker, the chat app or a call is active, never while the robot is held or lying down.
- Idle recenter: after 20 s with no sound and no face, the head returns to center and stays.
- The scan is Home's decision ("scan now", with a bounded path); the robot runs it and reports faces and bearings. It decides nothing itself.

## 3. Layers

1. **Stack models:** sound tagging (installed), voice activity, vision tags. They return facts and keep nothing.
2. **Home:** ranks the facts in the table above, applies the household's rules (quiet hours, who may be notified, child and guest gates), and sends a short command: `look_at(bearing, hold_s)`, `scan(path)`, `recenter`.
3. **Robot:** moves within its own safety limits and sends facts: bearing, faces, `source_evidence`. No sound classification of its own, no stored audio.

## 4. Fire, smoke and safety

- Wording is fixed: "Something may be wrong, check." Never "fire detected" or "safe". The home's smoke alarm remains the detector; the robot is a second pair of ears, not a safety device. The note says so in the setting's text.
- Listening for these sounds all day is always-on microphone use. It needs an owner rule and an architect verdict before any build (PRIVACY and SAFETY rules; a child's profile and guests must not change what is listened to). It must also say whether it works when the robot sleeps.
- Rule A1 stands: audio is classified and dropped; the class is held in memory for at most 10 minutes and never written to disk, a log or a stored offer. No day log of classes. (This replaces an earlier draft of this note that kept a day log.)

## 5. Testing without a person

- Replay traces: the robot's own `turn-trace` and direction logs, plus a list of (time, class, bearing) events, fed to Home's ranking; the expected command list is the test.
- Synthetic sounds: generate files (tones, short clips from the Stack's 12 fixture classes once `SCENE-02b` fixtures exist). Write them to files; play nothing.
- Failing-first tests: smoke_alarm beats speech; a dog bark never turns the head twice in 15 s; no scan while the speaker is active; scan stops on a face; recenter at 20 s.
- Robot-side proof comes last and needs a person and sound allowed (a session that has that approval).

## 6. Build order

1. Home ranking and command rules with replayed traces (no robot, no rule change; priorities 2 to 5 only).
2. Robot `look_at` and `scan` in `spark/` behind the motion gate; proven on the robot when allowed.
3. Sound-tagging bench on fixture clips (`SCENE-SOUND-BENCH-01`), then thresholds.
4. Safety class notices, only after the decisions below.

## 7. Decisions (owner, 2026-12-15)

1. **Safety sounds** (smoke, glass, siren; shouting joins them): yes, alert only: "Something may be wrong, check the room." Never a detection claim.
2. **While asleep:** the robot wakes for safety sounds only. Everything else is heard awake only.
3. **Who is told:** owners only.
4. **Doorbell and knock:** yes, one slow look toward it, no spoken line.
5. **Quiet hours:** no scans and no looks inside the window; safety sounds are excluded. Default 22:00 to 07:00, configurable per home and per robot.

Settings shape: reuse `household.quiet_hours.from` and `.to` (exist, default 21:00 and 07:00 today; one definition). Open choices that follow: change the household default to 22:00, and add a device-scoped override `robot.quiet_hours.from` and `.to` that falls back to the household value. Both are settings-registry rows (`robotSettingsKeys.json`); no spec record changes, so no spec-first step.

## 8. Architect verdict and the rule to commit

Supersedes: nothing. It extends [scene awareness](scene-awareness-2026-11-13.md) (decision 17: sound is a hint, never a safety input) and `sound-events-2026-11-28.md`.

Verdict (architect agent, 2026-12-15, files `data-scratch/architect/ATTENTIVE-03.verdict` and `ATTENTIVE-04.verdict`):
- **ATTENTIVE-03: NEEDS-RULE-CHANGE.** Rule A5 allows only a doorbell or knock look and the wake, look and owner notice for smoke, siren, glass and shouting. Table rows for baby crying and for pets (look once), and speech turns, are not in A5. Fix chosen: cut those rows from this item until A5 is extended (an owner decision); the safety and doorbell parts fit. A1, A2 and decision 17 are met.
- **ATTENTIVE-04 (voice cue): APPROVED** under A6 and A2. Non-blocking: a child's or guest's voice can reach "person", so keep the test that age and role stay out of the gate, and never let `knownVoice` loosen the strict child and unknown-voice test of ATTENTIVE-01. The 0.55 threshold is unmeasured.

Draft of rule A5, for the "Ambient sensing" area of `docs/design/RULES.md`. Not edited here: only Jesse commits it, with `Owner-approved: 2026-12-15`.

> A5. **A heard sound may move a robot's head and wake it, never speak for it.** A robot an admin has set to `continual` (A2) may act on a typed event from the closed list: a doorbell or knock gets one slow look toward the sound; a smoke alarm, siren, glass break or shouting event may wake a sleeping robot, make it look toward the sound, and send owners one notification, "Something may be wrong, check the room." That wording is fixed. The robot says nothing aloud, makes no detection or safety claim, and the event never reaches the safety-alarm module, which only a real sensor alarm uses (A3, decision 17). No class, score or bearing is stored (A1). A look or scan is held inside quiet hours; a safety-class event is not. A child's own device and a guest never enable it. A robot's own microphone while asleep is read only by the sound tagger, and only after an admin turned `continual` on for that robot.

Backlog row (added to `docs/BACKLOG.md`, status: waiting on rule A5):

> - [ ] **ATTENTIVE-03: the robot looks toward heard sounds and scans the room** (M, Home and bot; record [robot-attend-and-scan-2026-12-15.md](robot-attend-and-scan-2026-12-15.md)). Objective: Home ranks heard events and sends `look_at`, `scan`, `recenter`; the robot only moves and sends facts. Acceptance: replayed traces in section 5 pass; doorbell gives one look and no speech; a safety-class event sends one owner notification with the fixed wording and never imports the alarm module; nothing inside quiet hours except safety; no class on disk. Reuse check: SCENE-02c to 02e, `quietHours()`, `search`. Out of scope: promoting sound to the alarm path (decision 17). Needs rule A5 and SCENE-02c. Exit: named tests. Status: design decided; rule A5 awaits owner commit.

## 9. Natural attention

The owner's ask (2026-12-17): the robot should behave like company in the room. It watches what is interesting, loses interest in what is not changing, and comes back when something happens. This section is a proposal: none of it is approved or built. A5 allows only its listed sound looks, and identification rule I1 allows no other unasked movement.

### The story it must pass

| What happens | The robot |
|---|---|
| You sit down and look at it | looks at you |
| You settle, barely moving, facing the TV, sound coming from there | drifts to the TV |
| You move a lot or make a noise | looks back at you |
| You settle again | returns to the TV |
| The dog walks in | turns and follows the dog |
| The dog lies down and chews a bone | goes back to the TV |

### How it chooses

One thing holds attention at a time. Each candidate (a person, a pet, a screen, a sound direction) has an interest score.

- **Start value by kind:** someone talking to the robot is highest, then a moving person or pet, then a playing screen, then a still person or pet.
- **Change raises it:** new in the room, coming closer, moving faster, a new sound from that direction.
- **Sameness lowers it:** the longer nothing changes, the less interesting it gets. This is why a chewing dog loses to the TV.
- **A screen stays interesting** while its sound and picture keep changing, up to a limit, after which the robot glances back at the person.
- **No twitching:** a new target must beat the current one by a margin, and each gets a minimum look of a few seconds.
- **Interrupts:** the robot's name, speech to it and safety sounds win at once.

Looking where a person looks (head direction toward the TV) adds to that direction's score. All values are first values, tuned on recorded traces.

It should look alive: a small glance before a full turn, slow eased moves inside the motion gate, and a check back on the person now and then. It never speaks because of what it is watching.

### Where it runs

The choice must be fast and work without a hub, so it runs on the robot: positions, movement and sound direction only, held in memory and dropped. No picture is stored or sent for this. Naming what it is watching still goes through Home and its rules. Detecting a dog or a screen on the robot's computer is not yet benched; if it is too slow, the first version follows faces, movement and sound direction only.

The setting and quiet hours that gate scans gate this too, and turning the camera off stops it.

### Rules and changes it needs (owner only)

- A new rule allowing unasked head and body movement from what the robot sees and hears, on a robot an admin set to allow it.
- That rule carries the A2 and A5 limits: off by default, never enabled by a child's device or a guest, and no movement while the robot is held or lying down (place memory P7).
- It replaces two rows of section 1: pets ("look once") and music_tv ("ignore").
- The robot-side choice changes section 3, where Home decides and the robot only moves.

### Proof

Record the story above as a trace of positions and sounds. The test expects the robot's target to follow the table, and fails today. The last proof is on the robot with a person in the room.

## 10. Attention modes

One scorer, several modes. A mode is only a set of values (what counts, how fast interest fades, how long to stay, where to rest), so there is no second attention system. Proposed, like section 9.

| Mode | Looks for | Fades with sameness | Rests on | Default for |
|---|---|---|---|---|
| Company | people, pets, screens (section 9) | yes, quickly | the person | robot |
| Watch | large movement, zones, people arriving | no for people | a set home view | PTZ camera |
| Viewing | the screen | no | the screen | asked: "watch this with me" |
| Find | one named thing, sweeping | not used | home, when found or given up | asked |
| Quiet | sound direction only | not used | center | quiet hours, per A5 |

The source sets the default, an admin can change it, and a person can ask ("keep watch"). Safety sounds behave the same in every mode. A fixed camera uses the same modes without the movement.

For a PTZ camera, try Frigate's own auto-tracking first, so Home writes no tracking code. It is unasked camera movement, so identification rule I1 means it needs an owner rule too. Mode values are defined once in commons and tuned on recorded traces.

## 11. What runs on the robot and what runs in Home

Proposed. A job runs on the robot when it must react in under half a second, runs all the time, or works from data that should not leave the robot. It runs in Home when it needs a large model, household memory or the web.

| Job | Robot | Home |
|---|---|---|
| Motion, sound direction, attention choice, movement limits | yes | no |
| Face finding (already on the robot, YuNet), following | yes | no |
| Wake word (already on the robot) | yes | no |
| Person, pet and screen detection, tracking | to be benched | no |
| Sound type, speech to text | no | yes |
| Who someone is, what a thing is, titles, logos, reading | no | yes |
| Memory, search, rules, who is told | no | yes |

Home cannot drive the fast loop from video: robot vision R1 allows one picture at a time, not a stream. So the robot chooses where to look, and sends Home one picture when something needs a name.

What a robot can do without Home depends on its level (section 13).

### Does detection fit

The robot's computer has four Cortex-A72 cores. One sample on 2026-12-09 showed about 58% idle with the chat app running. A published Pi 4 test, the same chip, ran [YOLOX nano](https://github.com/Qengineering/YoloX-ncnn-Raspberry-Pi-4) at 416 pixels at 7 frames a second, model time only. That suggests 3 to 5 frames a second may fit. It is not proven.

Bench before building: YOLOX nano at 320, on the robot, with the chat app running. Pass is at least 3 frames a second on no more than one core, without throttling. If it fails, the first version uses faces, movement and sound direction only.

## 12. Scenarios

Proposed. A scenario is more than a mode: it is a mode plus what is noticed, who is told and what the robot may say. Choosing one is a setting, never a second attention system.

| Scenario | Mode | Told or noticed | Today's rules |
|---|---|---|---|
| Hang out, be a buddy (default) | Company | nothing is sent | unasked movement needs a rule |
| Away, keep watch | Watch, plus Quiet's sound listening | owners: glass break, smoke alarm, siren, shouting, a person seen | sounds are allowed by A5; a person seen is not; quiet hours must not stop it |
| Companion for a senior with dementia | Company, calmer: stays with the person, little drifting to the TV | a named carer: shouting or smoke, later long stillness or night wandering | A5 notices go to owners only, so a carer who is not an owner needs a rule; so do stillness and wandering, with consent |
| Baby monitor | Watch on the crib, never loses interest | parents: crying | crying is cut from A5, so it needs a rule; live video to a phone is not designed |

Limits that hold in every scenario: a robot is not a smoke alarm, a fall detector or a medical or baby safety device, and the setting says so. It never reports that someone is safe. It can miss things when it is asleep, unpowered, offline from Home or facing the wrong way. Care scenarios need an adult to turn them on, A2 and A5 never let a child's device or a guest turn listening on (so a robot set up as a baby's own cannot listen), and consent for the person being looked after is not yet designed.

## 13. Stock and the three brains

Proposed. The MaiPai Agent is not a level of its own: it is what enables everything beyond stock. With it, a person picks a brain: MaiPai Mini AI, their own model, or MaiPai Home. A mode or scenario is offered only where the abilities it needs are present, declared through the shared capability registry (commons `BotIdentity`), never by a separate check per bot. The cells are intent, not tested.

| Ability | Stock | MaiPai Mini AI | Your own model | MaiPai Home |
|---|---|---|---|---|
| Follow faces | yes (Pollen's) | yes | yes | yes |
| Natural attention, modes | no | yes | yes | yes |
| Name people and things, read, titles | what Pollen's apps do | what its small models can | what your model can | yes |
| Household memory, telling an owner or carer | no | that robot only, no notices | that robot only, no notices | yes |

Mini AI and your own model run on the host computer and are not available yet.

## 14. Noticing how a person is

Proposed. None of this is built or tested. The robot notices signs and says what it saw. It does not diagnose.

| State | Signs it could use | How far to trust it |
|---|---|---|
| Asleep | lying or slumped, still for minutes, eyes closed when visible, quiet room | a guess, fine for going quiet |
| Feelings | voice tone, words, face | weak; used only to soften how it talks, never reported to others |
| Hurt or needs help | a fall (standing to lying fast), staying on the floor, a cry, "help", no answer when asked | misses many and raises false alarms; ask first, then tell a carer |
| Not breathing | none from the robot | never claimed |

When it sees a worrying sign it asks "Are you okay?". No answer, or a call for help, goes to the named carer. Speaking first and sending that notice need rules, and so does keeping the few seconds of movement a fall needs. Crisis resources and answers to a call for help stay as the safety standard requires, whatever this table says; asking, or telling a carer, never replaces them.

Body position can come from a small pose model. TensorFlow [lists MoveNet Lightning](https://blog.tensorflow.org/2021/08/pose-estimation-and-classification-on-edge-devices-with-MoveNet-and-TensorFlow-Lite.html) at 95 ms a frame on a Raspberry Pi 4 using all four cores, which is too heavy to run all the time beside everything else.

**Breathing.** A robot camera that moves, in the dark, looking at a person under a blanket, cannot be relied on to see breathing. The US FDA [warns against unauthorized infant monitors](https://www.fda.gov/medical-devices/safety-communications/do-not-use-unauthorized-infant-devices-monitoring-vital-signs-fda-safety-communication), camera ones included. Home should not offer breathing detection. For that need, use an authorized medical device with its own alarm. Home could later repeat that device's alarm as a sensor event; the device's alarm stays the one to rely on.

## 15. Prior art: the Reachy Mini app store

Surveyed 2026-12-17: 732 apps screened by script, 40 read in part, none run. Numbers are each author's own and unchecked. An app with no license gives ideas only, no code.

| Take | From | License |
|---|---|---|
| Combine lip movement (weight .65) and sound direction (.35), 1 s of evidence, 2 s minimum look, capped turn speed, idle glances every 5 to 10 s | [look_whos_talking](https://huggingface.co/spaces/EryriLabs/look_whos_talking) | MIT |
| Interest that decays: a face settles after 90 s, curiosity fades over 180 s, loud sounds wake it | [desk_pet_bird](https://huggingface.co/spaces/Ramadurga/desk_pet_bird) | none |
| On-robot pet detection every 2 s, a remark about the cat at most every 10 minutes, quiet hours | [k3-droid](https://huggingface.co/spaces/Polkat/k3-droid), [reachy_cat](https://huggingface.co/spaces/bubenkoff/reachy_cat) | Apache 2.0, MIT |
| A noise floor that falls fast and rises slowly; antennas show it is on watch or listening | [reachy-on-watch](https://huggingface.co/spaces/Anne-Charlotte/reachy-on-watch), [hermes_voice](https://huggingface.co/spaces/parichai/hermes_voice) | none |
| Cry detection and danger checks that skip the language model on the way to an alert | [baby-reachy-mini-companion](https://huggingface.co/spaces/ravediamond/baby-reachy-mini-companion) | Apache 2.0 |
| Face, hand and body models converted to ONNX run on the robot where MediaPipe crashed | [medcare_reachy](https://huggingface.co/spaces/pearlyjam21/medcare_reachy) | none |
| Actions from body landmarks in about 50 ms; small vision models scored at chance in the author's 24-frame test | [focus_buddy](https://huggingface.co/spaces/idormoy/focus_buddy) | Apache 2.0 |
| One owner of the robot's pose at 50 Hz | [YRobot](https://huggingface.co/spaces/thomas-yanxin/YRobot) | Apache 2.0 |

What this changes here: the action bench compares body landmarks with a vision model before choosing one, and section 9's scorer should take lip movement as a sign of who to watch.

The screening found no dementia mode, no real fall or sleep detection, no logo or TV recognition, and no single attention system across modes.

