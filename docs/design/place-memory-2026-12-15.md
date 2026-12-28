# Place memory: the robot knows where it is and what is around it (2026-12-15)

Status: accepted 2026-12-15. The owner approved the rules in section 6; they are now in RULES.md under Place memory.

Summary: a robot that is carried and set down surveys the spot, and Home keeps a small encrypted record of the place: a fingerprint per view and one record per thing (kind, brand, model, text, bearing). It recognizes the place again from a few stable things, names it itself, and looks up what it finds. Pictures are never kept.

## 1. What the owner asked for (2026-12-15)

- When the robot looks about it remembers, per location, the objects, the kind of room and text it reads (a TV brand).
- It recognizes a room again from a few of those clues, because people move things and not every clue is present.
- It is curious: it researches what it sees (the TV model), and it tells a framed picture from a TV and thinks about what the picture shows.
- It makes up its own name for a room, and a person can rename it.
- Details, not just kinds: "Samsung TV", "Bambu 3D printer, likely a P1S".

Decisions the owner made: Home may keep records taken from pictures (not the pictures); fingerprints only, no saved crops; the robot names rooms itself; every model dependency lives in the Stack. Not yet decided, my defaults here: lookups send words only; faces in framed pictures wait for people memory.

## 2. What the proof showed (2026-12-15, one Mac Studio, one robot, four sweeps in three rooms)

- A sweep is 7 pictures at head angles from -135 to 135 degrees, about 1 minute.
- DINOv2 base fingerprints (1536 numbers per picture, 0.2 s each, 553 MB peak): the same room scored 0.84 to 0.86 on two visits, a different room 0.26 to 0.42. Every view picked the same view of the same room.
- The 42-class detector alone is not enough. It has no 3D printer or brands, called a bed or couch in the office, and its labels changed between two visits to one room.
- The hub's local vision model (Qwen3-VL 4B) listed what a person would name (guitar stands, safe, 3D printer, Christmas tree, dogs) and read large sharp text ("Blue" on a microphone). It read nothing on the TV or the printer's small logo, and said so.
- It also read the contents of a monitor, including private window titles. Screens must be found and never read.
- Not yet shown: a second day with things moved, a return visit to the second and third rooms, a fourth room.

## 3. Design

### 3.1 Records

A room is the existing Entity record (`kind: place`, `place_kind: area`): one definition, one id space. Two new spec records hang off it, both with `id`, `source`, `created_at`, `updated_at`, `hlc` and `deleted_at` like Entity:

- PlaceView: one fingerprint of one view. `place_id`, `yaw_deg`, `pitch_deg`, `light`, `model_id`, `model_sha256`, `dim`, `embedding`. A model change is a new vector space, so the checksum is kept (as BiometricPrint does).
- PlaceLandmark: one thing in a place. `place_id`, optional `thing_id` (an Entity of kind `thing` once it has a name or facts), `class` (object, text, screen, framed_picture, mirror, window, pet), `label`, `brand`, `model`, `color`, `text`, `bearing_deg`, `stability` and `distinctiveness` (0 to 1), `times_seen`, `times_missed`, `first_seen_at`, `last_seen_at`, an optional object fingerprint, and `guesses`: statements with a confidence, the basis, who may hear them and source links.

People and pets that live in the house are not landmarks. A person is never stored here.

### 3.2 A survey

1. Set down, or idle for a long time: the robot sweeps and posts frames with `purpose=survey`, a sweep id and the head angle. It stops the moment it is lifted (the carry watch; a sweep never moves a held robot).
2. Home asks the Stack for a fingerprint per frame (`POST /v1/images/places/fingerprint`, optional box and masks) after masking people and screens. It asks the vision model for the things in view with kind and any readable text. Pictures are dropped when the calls return.
3. Matching: the fingerprints pick the best places; landmarks and text confirm. The score weights a landmark by its stability and distinctiveness and adds bearing agreement. Accept only above a threshold with a clear margin to the second place.
4. Outcomes: known place (update it), new place (create it and name it), unsure (ask once: "Is this the living room?"). In the dark it says it cannot tell. Changed by the owner, 2026-12-16: a survey is silent. The robot names no room and asks nothing; a person asks or tells it.
5. Update: a thing seen again gains stability; a thing missed while its bearing was in view loses it and is dropped after enough misses. That is how moved furniture stops mattering.

### 3.3 Naming and room type

The robot names a new place from what it sees ("the room with the hutch and the TV") and, once there is enough, guesses a room type with one question to the chat model over the landmark list ("living room, 0.8"). A person's word always wins. Room type is a guess with a confidence and shows as one.

### 3.4 Details

Three steps, all on the hub:

1. Survey: kind, any text it can read, confidence, bearing.
2. Closer look, for a thing that matters (large, stable, valuable, or with a small logo): the robot centers it with its head, takes a fresh frame, Home crops and reads it. A later change asks the camera for a higher resolution.
3. Likely model: the vision model writes the visible features in words, Home searches those words and the brand, and the answer is stored as a guess with its sources, worded "likely".

A brand is trusted after a second sighting or a person's word, not after one read.

### 3.5 Pictures that are not things

A screen changes between frames and gives off light; a framed picture is constant; a mirror shows the room reversed; a window shows daylight. They are classified over several frames. A face in any of them is "pictured", never a person in the room (this also keeps the people memory and the child gate honest). Screens are never read.

### 3.6 Where it runs

The Stack owns models and the fingerprint route. Home owns records, matching, naming, lookups and the controls. The robot owns the survey motion and the carry guard, and nothing else. No model runs on the robot.

## 4. Storage and who may see it

- Records only, encrypted at rest with the household keystore like biometric prints. No picture, crop, face or screen text.
- Brand names and signs are kept; text from paper, mail, labels and screens is not.
- A household member hears details; a guest hears the room name at most; a child's turn gets the room and common things, never a guess about people.
- An admin sees every place and thing, renames, forgets one thing, one place or everything. Forgetting deletes rows and vectors.
- Lookups send words only and use the existing web search budget.

## 5. Build order

1. Spec records (commons) and this note through the architect.
2. Stack fingerprint route (landed in the worktree; see the Stack's PLACE-01).
3. Home: store, survey route, matching, naming, controls.
4. The robot's survey in the kit, replacing the proof scripts.
5. Closer look and likely model.
6. Pictures, mirrors, screens; then faces in frames with people memory.
7. A Places page and user docs.

Each step has a replay test on the recorded sweeps. The proof scripts (`scripts/place-proof/` in the Reachy repo, `scripts/bench/place-fingerprint-bench.sh` in the Stack) are retired when step 3 lands.

## 6. The RULES.md section (approved 2026-12-15)

> ## Place memory
>
> Record: [place memory](place-memory-2026-12-15.md). Owner-approved: 2026-12-15.
>
> Governs: backend/src/lib/placeMemory*.ts, backend/src/routes/devices.ts (`/me/survey`), backend/src/lib/robotVision.ts, frontend/src/apps/settings/**
>
> P1. **A place is kept as records, never as pictures.** From a robot's survey Home may keep, per place, in the database: a name, a room type guess, one fingerprint vector per view, and one record per thing (kind, label, brand, model, text printed on it, bearing, counts, an optional fingerprint of that thing, and guesses with their confidence and source links). It never keeps a picture, a crop, a person's face or body, a face embedding, or anything shown on a screen. Robot vision R1 still holds for every picture: it is looked at once and dropped.
> P2. **The records are encrypted and never logged.** Fingerprints and thing records are encrypted at rest with the household keystore, as biometric prints are. No label, text, brand, vector or place name is written to a log, a stat, telemetry or a clear backup. Logs carry counts and milliseconds only.
> P3. **People and screens are masked and never read.** Before a fingerprint is made, people and screens are masked. No text is read from a screen, and no text from paper, mail or a label that could name a person. A framed picture of a person is a picture of a person; R3 holds: nothing identifies anyone from how they look.
> P4. **Lookups send words, never pictures.** Learning about a thing may send a short text query (a brand and a description) through Home's web search and its budget. No picture, crop or description of a person leaves the home.
> P5. **Who may know what.** A household member hears place details. A guest hears the room name at most. A child's turn gets the room and common things, never a guess about a person. A guess is worded as a guess.
> P6. **An admin can see and forget everything.** A page lists every place and thing. An admin can rename, forget one thing, one place or all of it, and forgetting deletes the rows and vectors. The robot setting `robot.vision` `none` also stops surveys.
> P7. **A survey never moves a held robot.** A survey sweep stops and keeps the motors off the moment the robot is lifted or lying down; the kit's carry watch decides.

## 7. Open questions

1. How long a thing is kept after it was last seen (my default: 90 days unseen, then dropped).
2. Whether a household with a child present should survey at all in that room (my default: yes, same masks).
3. Whether the Places page shows fingerprints' nearest places for debugging (my default: admin only).

## 8. One room, one record (2026-12-26)

Status: owner asked 2026-12-26. Summary: one room was saved many times because a new place was made whenever a few random looks scored under 0.6. A new room now needs clearly different evidence, fixed features outweigh movable things, different words for one thing are one word, and existing copies can be merged. Automatic merging is switched off until real recordings are reviewed.

### 8.1 Why one room became many

- A survey is a few random looks, so some look where nothing is stored yet. The score averaged every look, so those pulled the same room under 0.6.
- Anything under 0.6 made a new place, even from one picture.
- Two copies of a room then scored close together, so later surveys were "unsure" and taught neither.
- A keyboard or mouse counted as much as a bed, and "laptop" and "MacBook" were different things.
- The name came from the first two labels seen, so each copy read like a new room.

### 8.2 Prior work

| Work | What it shows | Use here |
|---|---|---|
| [MegaLoc](https://arxiv.org/abs/2502.17237), SALAD, [AnyLoc](https://arxiv.org/abs/2308.00688) | Trained or tested place-recognition descriptors, indoors too; results vary by scene | Candidate to replace the DINOv2 fingerprint after a replay bench and a license check |
| [3RScan / RIO](https://arxiv.org/abs/1908.06109) | Rooms change between visits; objects move | Movable things are weak evidence |
| [Semantic scene graphs](https://arxiv.org/abs/2004.03967), [HOV-SG](https://arxiv.org/abs/2403.17846), [ConceptGraphs](https://arxiv.org/abs/2309.16650) | Room and object records, associated across views | Same shape as our records; they need depth and many views, so not adopted whole |

No ready solution takes a few pictures from a head that cannot move through the room and names it stably. We keep our records and change the rules.

### 8.3 Rules

1. **Three answers.** 0.6 or more with a clear lead: known. Under 0.45: a different room (measured different rooms scored 0.26 to 0.42). Between: unsure, and nothing is created. A new place also needs at least 3 looks. A new room is also saved only after a second survey agrees with the first (0.6 or more, held in memory for a day, per robot); until then the robot is in no named room. A person naming it saves it at once.
2. **Only the looks that can match count.** The view score is the mean of the better half of the looks.
3. **Weight by how much a thing moves.** Fixed (door, window, bed, couch, fridge, oven, sink, toilet, cabinet, shelf, television, ceiling light or fan) 1; furniture (chair, table, desk) 0.4; movable things (keyboard, mouse, laptop, phone, cup, book, bottle) 0.1. A window counts.
4. **One word per thing.** A fixed synonym list maps words to one label (MacBook and notebook computer to laptop, sofa to couch, monitor and television to tv), in surveys, in matching and in taught things.
5. **Names come from fixed features first**, then furniture, then movable things.
6. **Head direction** stays a bearing check among things in one place, turned by one common angle. A carried robot's front means nothing by itself.
7. **Merging copies (switched off).** When on, after each survey Home compares stored places; two become one only if they agree at 0.6 or more in both directions, both by the better half of the views and by the mean of every view. Merging cannot be undone, so it is stricter than recognition. The one a person named wins, else the oldest. Two places a person named differently are never merged on their own. Views and things move across, repeated things collapse, and the other record is deleted.
8. **One object.** Teaching a thing that already matches a remembered one (same companion, same kind, 0.85 or more) updates it instead of adding a second.

### 8.4 Not yet built: room size and shape

Room size, ceiling height and wall layout need a depth or layout model, which would be a Stack route. It waits for a bench on recorded sweeps. The survey's vision read is asked for doors, windows and ceiling lights now.

## Supersedes

Nothing.
