# Sound events: build plan on SCENE-02 (2026-11-28)

Status: architect ruling 2026-11-28 on the first draft was DUPLICATE with rule conflicts, so this record is the resubmission as a delta on
[scene awareness](scene-awareness-2026-11-13.md) rows SCENE-02b, 02c, 02d, 02e and SCENE-SOUND-BENCH-01, under `RULES.md` "Ambient sensing"
A1 to A4 (landed, `Owner-approved: 2026-11-13`). Nothing here changes a rule. It does not replace the scene note; it picks the build order,
names what is new, and records the robot (StackChan) as the first consumer.

## Owner decisions (Jesse, 2026-11-28) and how they fit the rules

| Decision | Result |
|---|---|
| Opt-in per device, default off, adults enable | Matches A2: an admin enables a robot or hub device; an adult enables their own browser or phone; a child's device never runs it. |
| Nothing stored but a one-line event | A1 is stricter: no label, class or score is ever written to disk, logged or readable. Events live in memory for at most 10 minutes. So: no stored event line. |
| An activity row for the household's adults | CONFLICTS with A1 ("no history, no route returns them"). Not built. The adults get the `house.sound_event` notification (A3 allows it for an adult who is away). Parked under FOR JESSE in the away log; only Jesse can change A1. |
| Fixed label allowlist, debounce | One closed list in the shared `sound-events.json` (commons spec, 12 classes in the scene note); Home and the robot read that file, never a second list. Per-class, per-device debounce is in `lib/hear.ts` (10 s for emergencies as in the scene note, 60 s for the rest). |
| Never triggers a tool by itself | Decision 17: hints only. An event is labelled background data, creates at most an offer and the notification, never the alarm path. The no-import test stays. |
| Stack: additive public route | `POST /v1/audio/events` (the scene note's name) on the public API behind the Home token. The speech worker's `POST /v1/audio/tags` is the engine behind it. |
| Optional tag stream on the speech session | Deferred (accepted by the architect): Home does not use that session, so it would be unwired code. |

## What the person sees

An admin opens Settings, Devices, a robot or hub device, and sees "Listen for household sounds": off, one sentence saying what it hears and
that nothing is recorded. With it on, adults who are away get one notification ("A smoke alarm sound was heard by the Kitchen robot") and the
robot may offer to check in. If the model is not installed the switch is disabled with the plain reason. Not a smoke detector replacement.

## Audio sources, in order

1. The robot is the microphone (first-class). StackChan streams its microphone to the hub on the voice socket `WS /stream`
   (`backend/src/routes/stt.ts`, device kind `robot`), and the robot tags itself in a later row (SCENE-02d, bot repo, 1 Hz). Hub-side first:
   while a robot's voice socket is open and its `device.ambient` is `continual`, the hub samples a 2 s window once a second, posts it to the
   Stack `events` route and drops it. Only robot and hub-device sockets are tapped; a socket whose signed-in person is a child, teen or guest
   is skipped (A2). The window never exceeds A1's 4 s. No new capture path: the same frames the voice path already receives.
2. Hub devices (pods, kiosk) through the same socket, same rules.
3. Browser and phone later (SCENE-02c frontend classifier), not in this build.

## Robot as first-class consumer (the hub contract; the firmware owner builds the robot side)

- The robot is complete without a hub: the feature is marked "Needs MaiPai Home" in its docs; with no hub paired the robot's behavior is
  unchanged. A robot-only classifier is SCENE-02d, a separate bot row.
- The hub reaches the robot only through the existing offer command (`robotOffers.ts`, INITIATIVE-01 gates): `offer` carries the id, the person
  and a plain line. For sound events the hub adds one optional field `cue`: a closed list `turn_toward`, `alert_face`, `calm_face`, `none`.
  Shared record change, so: spec first (`commons/spec` `robot-offer` gains optional `cue`), then hub, then the robot. A robot that does not know
  `cue` ignores it and says the line, so nothing breaks across versions.
- Reactions per class (existing faces, lights and earcons first; the firmware owner maps names to the master table and adds none unless it has
  no fit): doorbell, knock: `turn_toward` and the surprised face, line "Someone is at the door."; dog bark: `turn_toward`, no line; baby cry and
  smoke or glass alarm: `calm_face` (never frightening: no alarm earcon, no flashing lights), line spoken only to an adult, "I heard something
  in the kitchen. Want me to check on it?".
- A child in the room: the robot never speaks an alarm line to a child; with a child present the offer is dropped (INITIATIVE-01 already
  drops offers for a child's robot) and the adults get the notification. Gentle and parent-routed.
- Firmware changes belong to the StackChan firmware session. This record plus the fixtures under `backend/tests/fixtures/sound-events/`
  are the hand-off; the robot-side rows (SOUND-ROBOT-01 cue handling, SOUND-ROBOT-02 on-device tagging as SCENE-02d) are filed in the bot
  backlog with the contract above and are NOT built here.

## Stack (SCENE-02b)

`POST /v1/audio/events`: raw mono PCM16 (`sampleRate` query, at most 4 s), returns `{ events: [{class, score}] }` from the closed list only,
nothing stored, logs hold counts and milliseconds. 404 `component_not_ready` when the model is not installed; 503 when the speech worker is
busy (Home drops the window). Install state appears in admin health and the Engines row. Row in `/stack/v1/privacy`.

## Home (SCENE-02c server half, SCENE-02e)

`lib/hear.ts`: pure `decideSoundEvent(windowEvents, state, now)` (threshold per class, two windows in a row, debounce) and a sampler (one
request in flight per device, dropped when busy, speech priority: skipped while an utterance is open, at most 8 devices at once). `device.ambient`
setting: `continual | on_demand | none`, default `none`, admin only for robots and hub devices, household master off switch. Events held in
`scene.ts` memory only. Notification `house.sound_event` (adults, passive, configurable) and, for adults present, an offer. No activity row.

## Threat model

Sound is untrusted sensor input: a recording of an alarm can fake one, so it only offers and notifies and never reaches a tool, memory or
the alarm module (test: `hear.ts` imports nothing from the turn machine, tools or `safetyAlarm.ts`). Minors: a child's device never runs it,
child and guest sessions are skipped, children never receive these notifications. Privacy: nothing leaves the home, rule 6a (no class, score,
device or person id in any log). DoS: one request per second per device, body capped at 4 s. Model missing: the feature says so and stays off.

## Measurements before the rows are ticked

On the idle Studio: CPU and wall time per 2 s window, resident memory with the model loaded, and per-class hit and false-alarm rates on fixtures
(SCENE-SOUND-BENCH-01). Thresholds are set from these. The stock model test clips are animals; alarm and glass fixtures must be synthesised or
licensed and their source recorded in the fixture README.

## Build order

1. SCENE-02b Stack route, health, privacy row, tests. 2. commons `sound-events.json` and `robot-offer.cue` (spec first). 3. Home `hear.ts`,
setting, age gates. 4. Voice-socket sampler for robot and hub devices. 5. Notification and offer. 6. Docs (user page grade 6, dev page).
7. Dev-hub preview. 8. Bench numbers.

## Built and left open (2026-11-28)

Built: the closed vocabulary and the optional robot offer `cue` in `commons/spec` (spec-v0.1.494); the Stack route `POST /v1/audio/events`
(SCENE-02b, thresholds provisional); in Home the hear core, the `device.ambient` and `house.ambient.enabled` switches, the `house.sound_event`
notifications for adults (ambient tier never notifies), and the sampler on the voice socket for robot, pod and hub devices.

Not built, and why:

- The robot offer and `cue` hub wiring (SCENE-02e). An offer is a stored row, and its line would name the heard class. Rule A1 forbids
  keeping a class anywhere on disk or in a persisted queue, so building it needs an owner ruling (a class-free stored offer, or an
  in-memory offer queue). The `cue` field is in the spec so the robot side can be built the day the ruling exists.
- The activity row for adults (Jesse asked for it). A1 forbids a readable history of heard sounds. Only the notification exists. A notification
  is stored until dismissed (that is how every notification works); it is the one place a heard class is visible, for the adults it is for.
- The browser and phone classifier, the listening indicator and `/me/scene` (SCENE-02c, later part).
- Robot-side rows (firmware owner, not edited here): SOUND-ROBOT-01 handle `cue` on an offer (`turn_toward` and the surprised face for a
  doorbell or knock, `calm_face` and no alarm earcon for a baby cry, smoke or glass, never frightening, nothing spoken to a child);
  SOUND-ROBOT-02 on-robot tagging at 1 Hz as SCENE-02d. Contract for both: a Home `offer` command with an optional `cue` from
  `commons/spec` `robot-offer` (`turn_toward`, `alert_face`, `calm_face`, `none`); a robot that does not know `cue` ignores it.
- Measurements (SCENE-SOUND-BENCH-01): CPU and latency per window, resident memory with the model loaded, and false-positive rates on
  fixtures. Waits for an idle Studio (load average was 17 to 20 on 2026-11-28).

## Listening indicator and generic robot reaction (2026-11-29, owner answers)

- Sound history stays notification only (rule A1). The listening indicator is a live sign, not a record: `GET /api/devices` rows carry `listening`
  (true while `device.ambient` is `continual` or `on_demand`, the household switch `house.ambient.enabled` is on, and the kind is robot, hub or pod).
  It is computed from the two switches on each read. It holds no sound name, class, time or count. Shown as a "Listening for sounds" Badge on the
  device card (`DevicesSection`) and the robot card (`RobotBody`), the kit's shipped Badge as it is.
- Robot cue contract: the reaction to a heard sound is generic. A robot that receives or detects a sound event shows a gentle face or light and
  turns toward the sound (cue `turn_toward` or `calm_face`). It never speaks or displays the sound's name, and stores nothing about it. A line
  that names the sound is not allowed on the robot. Firmware owner builds it (SOUND-ROBOT-01); a robot that does not know `cue` ignores it.
