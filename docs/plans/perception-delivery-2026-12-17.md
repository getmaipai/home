---
title: "Perception delivery plan (2026-12-17)"
type: reference
audience: developer
---
The perception, attention and companion designs break into 47 small deliverables across Stack, commons, Home and reachy-mini. 38 can start under today's rules, 2 wait on an owner decision and 7 wait on draft rules. Each has a proof that fails today. Six benches come first, because several model choices are unproven.

Plan, never published. Written from a review of the three designs on 2026-12-17: [perception](../design/investigate-and-identify-2026-12-16.md), [attention and the body](../design/robot-attend-and-scan-2026-12-15.md) and [companion presence](../design/companion-presence-2026-12-17.md), with the [draft rules](../design/perception-rule-drafts-2026-12-17.md). The architect has not ruled on the restructured designs, and no code was written.

## What the review found

Checked against `origin/main` of home, stack, commons and reachy-mini, and against each model's own license page.

1. **No companion behavior exists.** A companion is persona text, a voice and a look. Nothing in it covers attention or speaking first, so "the companion drives it" is new work that starts in commons `spec`.
2. **The offer system has no caller.** Its gates are built, nothing ever creates an offer, and it is off per device by default.
3. **"Already in the Stack" was wrong for five jobs.** The Stack has no face, text reading, body pose or video understanding route, and its only picture fingerprint is for places. Faces run in Home.
4. **Portuguese exists nowhere, and Spanish barely.** No language detection is wired, long recordings are English only and every voice is English. The speech model's Portuguese training data is European.
5. **Three safety gaps in unasked identification.** Nothing sorted a private screen from a media screen, transcribing dialogue would also transcribe the room, and no single guard built the words that leave the home.
6. **Today's sound notice does not match rule A5.** It goes to all adults and names the sound class in stored text. A5 says owners and a fixed sentence, and A1 says no class on disk.
7. **Two attention scorers exist** (commons `bot-host` and the robot kit's own steering), and the note proposed a third. The plan keeps one.
8. **Unsupported numbers.** The robot's "58% idle" had no source. The 7 frames a second detector figure came from a likely overclocked board and covers the model alone.
9. **Stale text.** The kit's folder is `agent/`, not `spark/`. Rules I1 to I8 were copied into the note with older wording. Now-playing was called unbuilt and is partly built.
10. **License facts to act on.** AcoustID's free lookups are for non-commercial use, the face model's authors trained on a withdrawn data set, and no logo detector with a usable license was found.
11. **No pose model ships.** The stick figure work was an uncommitted experiment. Two of its five models have weights a product can use.
12. **An outside suggestion was checked.** Sensor rules for care and matching logos at home fit and are adopted. Its speed claim for pose on small boards is wrong, a folder of reference logo pictures would break rule I2, and falls read from drop speed need a camera stream.

## How to read the tables

- **Proof** is a command or file that fails today. A test file that does not exist fails, so each row also says what the test must assert.
- Home tests run from `backend/`, Stack tests from `backend/` in the stack repo, spec tests from `spec/` and `bot-host` tests from `bot-host/` in commons.
- **After** lists the deliverables that must land first.
- The session that takes a deliverable records it with `promise add perception <ID>` and the proof command before it starts.
- IDs are `PERCEPT-NN`. A backlog row is added, in the item template, by the session that takes the deliverable and after the architect has ruled on the designs. None is added now.

## Phase A: prove before building

No rule change needed. Each ends with a written report and a verdict that names the model to keep.

| ID | Deliverable | Repo, layer | Proof | Person or hardware |
|---|---|---|---|---|
| PERCEPT-01 | Title bench: can the local vision and speech models name a title from 20 recorded clips using text, visible clues and dialogue? Stop the film and show work if they cannot | Home, bench | `bun scripts/bench/perceptionTitle.ts --verify` exits 0 only with 20 scored clips and a verdict | a person records clips from owned media; no live video service (V1) |
| PERCEPT-02 | Speech bench in Latin American Spanish and Brazilian Portuguese: Parakeet v3 against Whisper large v3 turbo, word error and language detection | Stack, bench | `bun run bench:stt-languages -- --verify` | clips from a public corpus with a license that allows it, or native speakers |
| PERCEPT-03 | Robot headroom bench: free cores with the chat app awake, then YOLOX nano at 320 pixels. Pass is 3 frames a second on one core with no dropped movement frames | reachy-mini, body | `bash scripts/verify.sh robot-detect-bench` | the robot, and the owner's word to use it |
| PERCEPT-04 | Pose and action bench on the hub: ViTPose+ base, MoveNet Lightning and Apple Vision body pose for posture; body landmarks against the vision model for 10 action pairs | Stack, bench | `bun run bench:pose -- --verify` | a person acts the clips (standing, sitting, lying, a staged fall) |
| PERCEPT-05 | Text reader bench: Apple Vision against the RapidOCR Home already ships, on 30 photos of screens and labels in three languages. Keep one | Stack, bench | `bun run bench:read-text -- --verify` | a person takes the photos |
| PERCEPT-06 | Frigate with recordings and snapshots off: do events still reach Home Assistant? | Home, bench | `grep -q '^Verdict:' docs/reports/frigate-events-without-recording.md` | a Frigate install and one camera |

## Phase B: shapes in commons spec

Spec first, as the platform rules require. Each lands with fixtures, a `spec` tag and a Home pin.

| ID | Deliverable | After | Proof |
|---|---|---|---|
| PERCEPT-07 | Source and observation shapes: what a source can do (see, hear, aim, over time) and one input (picture or sound, time, source id, language) | | `bun test perception-source` validates a robot, a camera, a still and a chat upload fixture |
| PERCEPT-08 | Thing and logo records with id, provenance and clock stamp (rule I2) | | `bun test thing-record` rejects a record that carries a picture or a person |
| PERCEPT-09 | Face print subject kind: household, met at home, performer (rule I4). Additive | | `bun test biometric-print-subject` |
| PERCEPT-10 | Attention mode vocabulary (company, watch, viewing, find, quiet) and the companion presence block | | `bun test attention-modes` and `bun test companion-presence`; a persona with no block still validates |

## Phase C: models in the Stack

| ID | Deliverable | After | Proof | Person or hardware |
|---|---|---|---|---|
| PERCEPT-11 | Read text from a picture: one route that returns lines, boxes and a language | 05 | `bun test readText` reads a Spanish and a Portuguese fixture and tags each | |
| PERCEPT-12 | Fingerprint anything: generalize the place fingerprint route to a boxed thing or logo, same DINOv2 model | | `bun test fingerprintThing`: two photos of one object score closer than two objects | |
| PERCEPT-13 | Speech with language detection; long recordings stop refusing Spanish and Portuguese | 02 | `bun test sttLanguage`: fixtures return `es` and `pt`, and an unsure clip says so | |
| PERCEPT-14 | A Spanish and a Brazilian Portuguese voice, weights license read first | | `bun test voiceLanguages`: the voice list declares `es` and `pt-BR` and each speaks a fixture line | a native speaker of each judges the sound |
| PERCEPT-15 | Split a video file into changed frames and its sound track, no model | | `bun test videoSplit`: a 3 scene fixture returns 3 frames and one track | |
| PERCEPT-16 | Body keypoints for one picture, with the model PERCEPT-04 kept | 04 | `bun test poseKeypoints`: a lying fixture and a standing fixture differ in posture | |

## Phase D: capabilities in Home

All allowed by rules I1 to I8 unless marked.

| ID | Deliverable | After | Proof |
|---|---|---|---|
| PERCEPT-17 | One intake: a robot look and a chat picture become the same observation, and nothing downstream reads the source kind | 07 | `bun test tests/perception/intake.test.ts` |
| PERCEPT-18 | Know it once: unchanged picture, same spot, fingerprint recall, then the costly checks | 12, 17 | `bun test tests/perception/knowOnce.test.ts`: the same picture twice makes zero Stack calls the second time |
| PERCEPT-19 | Thing memory: encrypted records, an admin page to see and forget, nothing in a log. Risky surface: full gate and a code review | 08, 12 | `bun test tests/perception/thingMemory.test.ts`: forget deletes rows and vectors; a log scan finds no label |
| PERCEPT-20 | Private screen sort, then read text into the look. Unsure counts as private | 11, 17 | `bun test tests/perception/privateScreen.test.ts`: a messages screen fixture yields no text, no query and no memory |
| PERCEPT-21 | One builder for every outside query: words only, never a person's description or private screen text (rule I5) | | `bun test tests/perception/outboundWords.test.ts` |
| PERCEPT-22 | What is playing: finish now-playing (MUSIC-ID-06) and read the title from a Home Assistant media player | | `bun test tests/perception/whatIsPlaying.test.ts` with a fake player |
| PERCEPT-23 | Dialogue is transcribed only while `music_tv` is heard, for a few seconds, then dropped | 13 | `bun test tests/perception/mediaDialogue.test.ts`: room speech with no media makes no transcript |
| PERCEPT-24 | The investigate loop as a tool: cheapest check first, evidence list in memory, a guess with confidence, stop at 6 passes or 45 s | 17, 20, 21, 22 | `bun test tests/perception/investigate.test.ts`: stops when confident, stops at budget, a partial answer names what failed, child and teen rating and search gates apply, and private screen text is never said |
| PERCEPT-25 | A chat picture question uses the loop and what Home remembers, and teaches nothing unless told (rule I8) | 18, 19, 24 | `bun test tests/perception/chatUpload.test.ts`: memory row count is unchanged after an upload, child and teen gates apply, and private screen text is never said |
| PERCEPT-26 | Video in chat: attach, split, answer | 15, 25 | `bun test tests/perception/chatVideo.test.ts`, and a preview screenshot of the composer taking a video |
| PERCEPT-27 | Logo memory: recall, word search, compare at home, and "teach this logo". The picture is dropped | 08, 12, 19 | `bun test tests/perception/logoMemory.test.ts`; first a bench of 20 household logos |
| PERCEPT-28 | Performer recall: cast by words, compare on the hub, keep a print. Waits on the headshot source decision | 09, 24 | `bun test tests/perception/performer.test.ts`, a child or teen ask passes the rating and search gates, nothing from a private screen is said, and a measured false name rate in `docs/reports/` |
| PERCEPT-29 | People met at home: a face and a spoken name, no enrollment. Follows the consent design in investigate and identify, section 8. Waits on a safety review and an architect verdict | 09 | `bun test tests/perception/metAtHome.test.ts`: no print without a spoken yes; a child's print needs that child's own parent; unsure age counts as a child; an admin can forget it |
| PERCEPT-30 | Languages in Home: a `pt-BR` locale, reply language on spoken turns, language carried on transcripts and read text | 13, 14 | `bun test tests/perception/languages.test.ts` |
| PERCEPT-48 | Name an enrolled, opted-in speaker by voice on a robot (is ROBOT-VOICE-ID-01; build it once, under that ID) | | | `bun test tests/perception/robotVoiceName.test.ts`: an opted-in voice is named, any other is unknown, and the age band does not change |
| PERCEPT-49 | An unnamed face seen again is recognized as the same one, held in memory only and gone on restart; nothing is written until a name is learned (I4) | 09 | D11 | `bun test tests/perception/unnamedPerson.test.ts`: the same face returns as the same unnamed person, a restart forgets it, and no print of an unnamed face or voice reaches disk |
| PERCEPT-50 | Link a voice to a face when the person is seen speaking more than once; split a wrong link | 49 | D10 | `bun test tests/perception/linkVoiceFace.test.ts`, and a measured wrong-link rate with two people and a television |
| PERCEPT-51 | Name an unnamed person from speech, correct it, and forget them | 49, 29 | D10 for voice | `bun test tests/perception/naming.test.ts`: "this is Sam" names, a correction wins, nothing is kept without a yes, "forget me" removes prints and link |
| PERCEPT-52 | Memories attach to a named person through the existing memory system (uses MEM-SPEAKER-01's confidence) | 51 | | `bun test tests/perception/personMemory.test.ts`: a low-confidence speaker writes nothing; naming someone opens no one's memories |

## Phase E: companion behavior in Home

| ID | Deliverable | After | Waits on | Proof |
|---|---|---|---|---|
| PERCEPT-31 | Resolve a companion's presence block for a robot or a chat, with defaults | 10 | | `bun test tests/companionPresence.test.ts`: two companions on one robot give two profiles and the same permissions |
| PERCEPT-32 | The first real offer: a noticed event becomes a robot offer through the existing gates, storing no sound class (finishes SCENE-02e). A doorbell, knock or safety sound never makes the robot speak (A5) | | | `bun test tests/perception/noticeOffer.test.ts`: an offer row exists, holds no class, is refused in quiet hours, and a doorbell, knock, smoke, glass, siren or shouting event creates none |
| PERCEPT-33 | The look that rides with a question: 10 cases where the answer must ask, not assert ("Is that salt?") | 17 | | `bun scripts/bench/lookWithQuestion.ts --verify`; the last check is on a robot |
| PERCEPT-34 | A task session: looks again and speaks up about a mistake or danger | 31, 32 | D4 | `bun test tests/perception/taskSession.test.ts`: ends on stop, on timeout and when the task ends |
| PERCEPT-35 | Interactive mode: remarks start only from allowed kinds of evidence, with the manners counters | 31, 32 | D9 | `bun test tests/perception/interactive.test.ts`: a replayed day gives no remark over media or a call, none from a person's body, nothing private (private screen, printed mail, documents) with others present, at most the set count |
| PERCEPT-36 | The scenario setting, with "be a buddy" only. Others stay hidden until their rules exist | 10, 31 | | `bun test tests/perception/scenario.test.ts`: a scenario whose ability or rule is missing is not offered |
| PERCEPT-37 | Care notices from sensors: a door opened at night, a stove left on. Architect verdict first | 36 | D5, D6 for a carer | `bun test tests/perception/careSensors.test.ts` with fake sensor events |
| PERCEPT-38 | Posture signs and "Are you okay?" | 16, 35 | D2, D5, D9 | `bun test tests/perception/posture.test.ts`: upright then lying and still asks once; no answer notifies the named person |

## Phase F: attention and the body

| ID | Deliverable | Repo, layer | After | Waits on | Proof | Person or hardware |
|---|---|---|---|---|---|---|
| PERCEPT-39 | ATTENTIVE-03 as designed, plus the A5 notice: each owner, the fixed sentence, no class stored. Needs hearing with no conversation open (SCENE-02c, SCENE-02d) | Home | | | `bun test tests/attentiveRanking.test.ts`: a smoke alarm beats speech; one owner notice with the fixed words; nothing in quiet hours but safety | |
| PERCEPT-40 | One attention scorer with modes as values, and the story trace as its test | commons, `bot-host` | 10 | | `uv run --python 3.13 pytest -q tests/test_attention_story.py` | |
| PERCEPT-41 | The robot kit uses the shared scorer for faces and speakers, replacing its own steering | reachy-mini, `agent/` | 40 | | `python -m pytest -q agent/tests/test_shared_scorer.py`, then `bash scripts/robot-drift.sh` | the robot and a person in the room |
| PERCEPT-42 | Natural attention on the robot: screens, pets and movement | reachy-mini, `agent/` | 03, 41 | D1, D3 | `bash scripts/verify.sh robot-attention-story` | the robot, a TV, a person |

## Phase G: cameras

| ID | Deliverable | After | Waits on | Proof | Person or hardware |
|---|---|---|---|---|---|
| PERCEPT-43 | A camera as a source: an admin adds one that Home Assistant exposes, and Home takes one picture on an ask (rule I7) | 17 | | `bun test tests/perception/cameraSource.test.ts` with a fake Home Assistant: a non-admin cannot add one; no frame is written to disk | a real camera for the last check |
| PERCEPT-44 | Aim a PTZ camera on an ask through `look_at` | 43 | | `bun test tests/perception/ptzAim.test.ts` | a PTZ camera |
| PERCEPT-45 | Design who receives a camera alert and which alerts exist by default. A design note, then an architect verdict | | | `test -f docs/design/camera-alerts-*.md` | |
| PERCEPT-46 | Frigate events as gated notices | 06, 43, 45 | D5 | `bun test tests/perception/frigateEvents.test.ts`: a repeat is held until the thing leaves | a Frigate install |
| PERCEPT-47 | An action window on a camera stream: a few seconds in memory, "check this" after two windows agree | 04, 43 | D2 | `bun test tests/perception/actionWindow.test.ts`: frames are gone when the answer returns | |

PTZ tracking on its own waits on D1 and has no deliverable yet.

## What can start now

- **At once, in parallel:** the six benches (01 to 06), the four shapes (07 to 10), and PERCEPT-12, 15, 21, 22, 32, 39 and 40.
- **Next, as their inputs land:** the rest of phases C and D, then 31, 33, 36, 41, 43 and 44.
- **Also at once:** 48 (enrolled voices).
- **Blocked on a decision, not a rule:** 28 (headshot source) and 29 (consent design).
- **Blocked on a draft rule:** 34 (D4), 35 (D9), 37 (D5, D6), 38 (D2, D5, D9), 42 (D1, D3), 46 (D5), 47 (D2), and 50 and 51 (D10), 49 (D11); 52 follows 51.

Order of value: PERCEPT-24 with 20 and 21 gives "what is that?" on the robot and in chat. PERCEPT-40 to 42 give the buddy behavior. Care scenarios come last and need the most proof.

## Decisions for the owner

1. **Approve D1 and D3 (the robot watches what is interesting) and D4 (it speaks up during a task you asked for)?** These unblock the buddy behavior and the baking example.
2. **Hold D9 (speaking first outside a task) until D4 has run at home?** Recommended, so its limits come from real use.
3. **Turn down D7 (sending a face or logo crop out) and D8 (Home recording cameras)?** Recommended. D7 breaks "nothing leaves the home", and Frigate already records for a household that wants it.
4. **Hold D2, D5 and D6 (frame windows, notices to named people, carers) until the pose bench and a consent design exist?** Recommended.
5. **Where do performer headshots come from, and do face prints of performers and guests need legal advice before other homes get this?** Face prints are regulated in some places.
6. **AcoustID's free song lookup is for non-commercial use.** Keep it, pay for it, or turn outside song lookup off by default?
7. **The face model's training data includes a set its publisher withdrew.** Accept it, or bench a replacement?
8. **May sessions use the robot for PERCEPT-03, 41 and 42, and who records the bench clips?** Three benches need a person on camera.
9. **Which camera comes first, and does the household run Frigate?** PERCEPT-06 and 46 need one.
