---
title: "Investigate and identify: one perception loop for robots and cameras (design, 2026-12-16)"
type: reference
audience: developer
---
Home should answer "what is that?" from any camera or microphone: aim, collect evidence, guess, check, and repeat until it knows or runs out of budget. It adds media, logo and performer identification on top of the scene, sight and place records Home already has.

Design note, never published. Status: proposed; nothing is built. Architect verdict 2026-12-16: NEEDS-RULE-CHANGE. The owner approved section 6 on 2026-12-16; it is in RULES.md under Perception and identification.

## The principle

The owner's rule of thumb (2026-12-16): behave like a person. A person hears, reads and sees all the time, recalls faces from memory and matches them to facts. These are one ability, not features switched on one at a time. The limits are about what is kept and what is said aloud.

## Companions drive the behavior

The owner's direction (2026-12-17): these are capabilities for all of MaiPai Home, not robot features, and the human behavior belongs mostly to the companion, which drives both chat and the robot.

| Layer | Owns |
|---|---|
| Stack | the models that see and hear |
| Home capabilities | identify, remember, notice and search, callable by any part of Home |
| Home companion | what it cares about, when it speaks and how it says it, in chat and through a robot |
| Robot | the body: looking, moving, and the fast reflexes that cannot wait |

Attention, interest, interactive mode and the scenarios are companion behavior. One definition serves chat and every bot. A robot with no Home needs the shared part of it, which is why it is defined once and not written inside a bot.

## 1. What this adds

| Already designed (reuse, do not copy) | New here |
|---|---|
| Who is here, room, indoor or outdoor, weather, light: [scene awareness](scene-awareness-2026-11-13.md) | A source that is not a robot |
| One look at a robot's picture: [robot vision](robot-vision-2026-10-21.md) | A loop that asks a follow-up question of the world |
| Rooms and things: [place memory](place-memory-2026-12-15.md) | TV, film, printed and on-screen content, logos |
| 12 sound classes, attend and scan: [attend and scan](robot-attend-and-scan-2026-12-15.md) | Performer lookup, fire seen by camera |

## 2. Sources

A source says what it can do, and the loop plans only with that.

| Source | See | Hear | Aim | Over time |
|---|---|---|---|---|
| Robot | yes | yes | head and body | yes |
| PTZ camera | yes | if fitted | pan, tilt, zoom | yes |
| Fixed camera | yes | if fitted | no | yes |
| Stored still | yes | no | no | no |

`look_at(bearing, hold_s)` from the attend design is the one aim command; a PTZ adapter maps it to pan and tilt. Camera adapters are body halves; all judgment stays in Home, models stay in the Stack.

One pipeline serves every source. A source hands it frames, pictures or sound with a time, and nothing downstream knows whether that came from a robot, a camera, a file or a chat upload. A video is split into changed frames and its sound track.

A chat upload works the same way: the person asks a question about their picture or video, and only what the question needs is run.

## Languages

Reading and hearing detect the language on their own. English, Spanish and Brazilian Portuguese are required; others come as the models allow.

1. Every transcript or piece of read text is tagged with its language.
2. The original words are kept for the answer and translated only when needed.
3. Home answers in the asker's language: "That sign is Japanese. It says no entry."
4. When detection is unsure (two words, mixed speech), it says so.

| Job | Spanish and Brazilian Portuguese |
|---|---|
| Speech | [Parakeet v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) covers both with automatic detection. No Brazilian figure is published |
| Speech fallback | Whisper large v3 turbo (in the Stack), for weak results and languages outside Europe |
| Text | Apple Vision supports `es-ES` and `pt-BR`. Automatic detection needs its accurate mode; pin the language when already known |
| Spoken reply | Check that the household voice speaks each language; not verified |

Bench with Brazilian speakers, not European Portuguese, and with Latin American Spanish as well as Spain's. The Whisper fallback is used only if Parakeet fails that bench.

## Know it once

Work goes up a ladder and stops at the first rung that answers:

1. Nothing changed since the last frame (picture hash): do nothing.
2. The same thing is still in the same spot: keep the answer.
3. Its fingerprint matches something remembered: recall the facts.
4. Only an unknown thing gets reading, description and search.

Each fact carries when it was learned. A fixed fact ("that is a PlayStation 5") is never researched again. A changing one (price, latest update, what is on now) is checked again only when asked and old. A person's correction replaces what Home thought.

The owner approved both on 2026-12-16: the thing memory (RULES.md I2) and chat uploads (I8). An upload is examined when its owner asks, may use what Home remembers, and teaches Home nothing unless the person says it.

## Small, fast parts

Most of this is already in the Stack or Home. Speeds published for these models are mostly from NVIDIA GPUs, so each choice is benched on the hub before it is kept.

| Job | Start with | Try if it falls short |
|---|---|---|
| Changed frames | ffmpeg scene filter and a picture hash, no model | |
| Objects | YOLOX nano or small (in use) | [RF-DETR nano](https://arxiv.org/pdf/2511.09554), Apache 2.0 |
| Known-thing fingerprint | DINOv2 (base in use); bench the 21 million parameter small one | SigLIP 2 B/16 to match words to pictures |
| Sounds | the current small sound tagger | [CED-tiny](https://huggingface.co/mispeech/ced-tiny), about 6 MB |
| Speech, songs | Parakeet, Chromaprint (in use) | |
| Text | Apple Vision on the Mac | PaddleOCR elsewhere |
| Faces | SFace (in use) | |
| Describing | Qwen3-VL 4B, only on rung 4 | |

Turned down: [MobileCLIP2](https://arxiv.org/html/2508.20691v1), whose model files do not allow use in a product.

## Fast alerts from cameras

This is for cameras an admin has added (I7). The robot is not part of it: robot vision R1 allows one picture at a time, so a stream from the robot would need an owner rule. A camera alert does not wait for a description. Work is a funnel, each step running only when the one before it fires:

1. Motion check on a low-resolution stream.
2. Object detection where something moved.
3. Tracking, so a person or car keeps one identity and its position over time.
4. A simple rule on positions: in a zone, lingering, or touching another object. An interest score from class, zone, nearness, speed and dwell orders what is looked at first. It is not a threat rating: a knife in a kitchen is usually cooking.
5. The alert goes out through the existing gated paths (ambient sensing A3), with repeats held back until the thing leaves or changes.
6. A description comes later, only when asked or when an approved rule allows it.

Steps 1 to 5 use positions, not stored frames. Tracks live in memory. Frigate already does all of this, so Home takes its events and builds none of it. Who is alerted and which rules exist by default are not yet designed.

Frigate can save recordings and snapshots. I2 and I7 say camera frames are not written to disk, so both stay off unless the owner changes that rule.

A moving camera, such as a PTZ mid-turn, changes the whole picture, so motion checks run only while it holds still.

## Actions over time

Not approved and not to be built: it needs an owner rule. Robot vision R1 drops each picture after one look and sends no crop of a person, and I2 grants no frame buffer. The rule would have to allow a window of a few seconds in memory, with person-and-object crops used only to describe the action.

Some answers are not in any one frame. Getting into a car, washing it and breaking into it look alike in a still; the order of movements tells them apart.

1. The object detector watches for a person with something of interest (a car, a door, a can).
2. The last few seconds of frames are held in memory only and dropped when the answer is given.
3. When the two interact, or someone asks, 4 to 8 frames are picked from 3 to 5 seconds, cropped to the person and the object.
4. The vision model returns what happened in order, then the action and the cues for it.
5. A worrying action needs two windows in a row to agree, then is reported as "check this", never as fact: in answer to an ask, or through the gated offer and notification paths of ambient sensing A3. Repeats are not re-announced.

A stored still cannot answer this, and Home says so. On a screen, a cut between scenes ends the window. Frame counts are first values, to be benched.

Turned down: [VideoMAE](https://huggingface.co/MCG-NJU/videomae-base-finetuned-kinetics) action weights, which are licensed for non-commercial use.

## 3. The investigate loop

Home reads screens, names performers and listens for titles on its own, without being asked (owner, 2026-12-16). An ask ("turn to the TV, what is this?") adds aiming and the full loop. Each pass:

1. Pick the cheapest check that could change the answer.
2. Run it and add the result to an evidence list held in memory.
3. State a guess with its confidence and what supports it.
4. Stop when confident, or at 6 passes or 45 seconds (first values, to be benched). Otherwise repeat.

A screen is cropped and straightened before anything reads it. The vision model is not asked for a title: it lists what is visible ("a table covered in VHS tapes, a review show set") and writes a search query, and Home searches with those words through its own search. The query never describes a person (I5, place memory P4). Small models guess titles badly when asked outright.

Check order, cheapest first:

1. Ask what is playing: Home's now-playing report (MUSIC-ID-06, not yet built) or Home Assistant.
2. Read on-screen text, captions, logos.
3. Transcribe a few seconds of dialogue.
4. Classify the content from several frames and the audio (film, sport, news, code, document).
5. Search the web with words only.
6. Look for a performer (section 4).

An answer may be partial: "An action film. I think the lead is Tom Hanks, but I could not get the title." It never presents a guess as a fact, and it says what it could not do.

| Target | Evidence | Limit |
|---|---|---|
| Film or show | player state, title card, dialogue search | a short clip may not be enough |
| Music | player state, then Home's one song service ([music identify](music-identify-2026-11-13.md)) | library first; an outside lookup only when `music.identify.online` allows it |
| Printed or screen content | text reading, then type ("a Python script") | small or angled text fails |
| Logo or brand | vision model, then a word search | say "looks like" |
| Fire or smoke | several frames, smoke alarm sound | a warning to check, never "fire" or "safe" |

## 4. Performers on screen

For a face in a film or show, never send the face out.

1. Narrow the title with the checks above.
2. Fetch the cast list and public headshots by searching the title in words.
3. Compare the face on screen with those headshots on the hub, in memory.
4. Report a name only above a benched threshold, and drop every face and headshot when the request ends.

With no title, the loop first tries to find it from visible clues and dialogue (section 3), then other clues (a channel logo, a character name). If none works, it says it cannot tell who that is.

This applies only to a performer in published media. A live person in a room or at a door is named only by the enrolled household match Home already has. Turned down: sending a face crop to a reverse face search. It sends a picture out of the home, and it works just as well on a neighbor at the door.

A performer learned once is remembered: the hub keeps the name, the facts and a face print of a public performer, so the next recognition is recall, with no search.

The same memory covers people met at home: see a face, hear a name, remember both, with no enrollment. That is new biometric data about guests and children, so it follows the encryption, forgetting and age protections of today's face prints.

## Matching at home first

Words find a title or a logo with readable text. They can miss an unknown clip, a face with no title or an unfamiliar plain symbol. Before anything else is considered, the hub compares against images it holds: a library of brand logos and headshots of well-known performers. Nothing leaves the home. Headshot images are dropped once their face prints are made, the prints follow I4 (encrypted, visible to an admin and forgettable), and they are matched only against faces on a screen or in published media, never a live person (section 4). Coverage is limited, and no source for either library has been checked for license; that comes before any download.

Not approved: sending a crop out when local matching fails, to a celebrity-only or logo service (Amazon Rekognition, Google Cloud Vision). It would change I4, I5 and place memory P4, cost money and need an account. If the owner approves it, it is off by default, takes only a face or logo from a screen or published media, and never a live person. What those services keep is unchecked.

## Logos

1. A detector finds a logo and crops it, in memory.
2. Home checks the logos it already remembers. A match ends here.
3. The vision model reads any text on it and describes it in words.
4. Home searches with those words only. The crop is never uploaded (I5).
5. It compares the logo images that come back with the crop, on the hub.
6. On a match it remembers the brand and a fingerprint of the logo, so next time there is no search. Without one it says it does not recognize the logo.

The owner approved this memory on 2026-12-16 (RULES.md I2): a brand name and a logo fingerprint, encrypted and forgettable, never the picture, and nothing read off a private screen. A plain symbol that is hard to put into words is the weak case; a vision model may still name a famous one. Bench about 20 household logos before building past step 3.

Turned down as the recognizer: training on a logo dataset. [LogoDet-3K](https://arxiv.org/html/2008.05359v1) covers 3,000 brands and its copies list different licenses. [WebLogo-2M](https://weblogo2m.github.io/) covers 194 and is for academic research only.

## Helping in a conversation

Asked "how do I make a cake?" while you hold the salt, the robot should answer and also speak to what it sees: "Is that salt? The cake takes a pinch. If you meant it as the sugar, swap it." It asks rather than asserts, since salt and sugar look alike and only a label settles it.

| Level | What happens | Rules |
|---|---|---|
| With the question | one look goes with the ask and informs the answer | robot vision R1 to R3 allow it |
| While you work | "help me bake this" starts a session: it looks now and then, and speaks when a step is about to go wrong | repeated looks and speaking first need a rule |
| Uninvited | it notices and comments with no task asked | not proposed |

The session ends when the task does, when told to stop or after a set time. It interrupts only for a mistake that matters or a danger (salt for sugar, a hand near heat), never to narrate. It is not a safety device.

## Interactive mode: speaking first

Turned on by an adult, after an admin has enabled it for the device ("keep me company", "watch me and chime in"), the robot may start a remark, as someone in the room would. It is proposed, and needs draft rules D4 (remarks during a task) and D9 (everything outside a task).

It reuses the offer system Home already has (INITIATIVE-01, `robotOffers.ts`), with its may-address and quiet-hours gates: the model writes the words and never decides whether to interrupt. Plain code decides, from what was noticed. As A3 says of any proactive turn, whoever is listening is treated as an unknown speaker at the child band.

| Reason to speak | Example | When |
|---|---|---|
| Danger | a hand near heat, a pan left on | at once, over anything but another safety line |
| Mistake in a task you asked about | salt going in as the sugar | at the next gap, before the step is done |
| Useful | the dog is eating something off the floor, a timer's worth of time has passed | at a gap |
| Social | "Nice Star Wars shirt. Which film is your favorite?" | rarely, when you are free and nothing else is going on |

Manners, so it behaves like a person and not a narrator:

- Never talk over someone, a call or a show being watched, except for danger.
- A social remark comes at most a few times a day, never twice about the same thing.
- Ignored or told "not now", it backs off; "stop" ends the mode.
- Never remark on a body, weight, age, health, mood or state of dress, and say nothing private with others present.
- No remarks about how anyone looks. A remark about a shirt names what is printed on it, not the wearer.
- When unsure, ask ("Is that salt?"), or stay quiet.

The counts and gaps are first values, set from how often people answer. A missed danger is possible, so this is never a safety device.

## 5. Awareness

"I am in a kitchen, it is night, it must be winter" is mostly existing facts, joined. The room and indoor or outdoor come from the scene and robot vision. Night comes from the clock and the light bucket. Season comes from the date and the home's location, not from pictures; a picture that disagrees (snow in July) is worth saying, not believing. The clock can jump at robot boot, so the hub's time wins. A stored still has only its own timestamp, if any.

## 6. Rules this needs (owner only)

Place memory P1 and P3 and robot vision R1 block parts of this. The owner ruled on 2026-12-16 that Home always reads screens, always names performers and transcribes dialogue automatically. He approved the wording below; RULES.md is the authority.

- I1. Home may identify what a source sees and hears without being asked, on a source whose camera or listening setting allows it. It never moves a camera or body unasked beyond what the scan rules allow.
- I2. Apart from the face memory of I4, frames, audio, transcripts, screen text and evidence stay in memory and are dropped as robot vision R1 and ambient sensing A1 drop theirs. Nothing from them is written to disk or a log. A spoken answer is stored as any reply is.
- I3. Screens may be read. Place records still keep nothing shown on a screen, and paper and mail stay unread in surveys.
- I4. Home remembers faces as a person does: people met at home, learned from what is said, and performers in published media, kept as encrypted face prints an admin can see and forget. A stranger is never looked up on the internet by face.
- I5. Only words leave the home, never words describing a person or copied from a private screen (messages, mail, accounts, documents, passwords). No picture or crop leaves it (place memory P4).
- I6. Child and teen ratings and search gates apply to what is fetched and said. Private screen content is never said aloud.
- I7. A camera that is not a robot needs an admin to add it, and follows the same data rules.

Existing rules that stay as they are and bound the loop:

- No request to a live video service (V1). Cast, headshot and title lookups never go to one.
- `robot.vision` set to `none` refuses any look, and `on_demand` allows one only for the ask (robot vision R2).
- Listening needs `device.ambient` turned on for that device by an admin (ambient sensing A2). A1 does not cover transcribing, so the approved rule must add it, on those devices only.

## 7. Build order

1. Bench on about 20 recorded clips whether the local vision and speech models can name a title from on-screen text, visible clues and dialogue, comparing Qwen3-VL 4B with Gemma 4. Stop here if they cannot.
2. The loop on the robot, TV only, with checks 1 to 5.
3. Performer lookup, after I4 is approved, with a measured false-name rate.
4. A PTZ or fixed camera as a second source.

A proof of concept for step 1 is retired when the loop in step 2 replaces it.

## 8. Open questions

Needs the owner:

- Attention modes, including PTZ auto-tracking ([attend and scan](robot-attend-and-scan-2026-12-15.md), sections 10 and 11 say what runs on the robot).
- Natural attention: the robot moving on its own to watch what is interesting ([attend and scan](robot-attend-and-scan-2026-12-15.md), section 9).
- A short frame window for actions over time.
- Sending a face or logo crop out when local matching fails.
- Whether security cameras may record (I2, I7).
- Which cameras should the second source support first? Default: whatever Home Assistant already exposes.

Not yet designed or checked:

- Who receives an alert, and the default alert rules.
- The robot complete without a hub: this note puts the judgment in Home, and the org rule says the robot stands alone.
- Object tracking on the robot (a tracker such as ByteTrack or OC-SORT, license checked on the exact code), needed by natural attention.
- The shared record shapes (thing, face, logo, evidence) in commons `spec`, defined before anything is stored.
- The chat upload screen, camera adapters, and Spanish and Portuguese spoken voices.
- License of every model weight, checked on the exact file. A permissive code license does not cover the weights.

## Reuse check

- [Frigate](https://github.com/blakeblackshear/frigate) covers camera detection, sound events and PTZ tracking. It is the first candidate for the camera source in step 4, through Home Assistant or its own API, before any camera code of ours. It does not run a directed investigation.
- The loop uses Home's existing tool calling and web search. Look, sound tagging, speech to text and face matching are the Stack and Home parts already built.
- Music: the loop calls `identifySong` (MUSIC-ID-01) and adds no second identifier.

## Supersedes

Nothing.
