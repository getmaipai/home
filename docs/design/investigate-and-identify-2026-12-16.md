---
title: "Perception: one way to see, hear, read and recall (design, 2026-12-16)"
type: reference
audience: developer
---
Home answers "what is that?" from a robot, a camera, a stored picture or a chat upload through one pipeline: take in, recall what is known, check only what is unknown, answer with a stated confidence. Rules I1 to I8 allow it. None of it is built.

Design note, never published. Status: rules I1 to I8 approved 2026-12-16 ([RULES.md](RULES.md), Perception and identification); reviewed against the code and restructured 2026-12-17; the architect has not ruled on this version. Build order and proofs: [perception delivery plan](../plans/perception-delivery-2026-12-17.md).

## 1. The principle and who owns what

The owner's rule of thumb (2026-12-16): behave like a person. A person sees, hears and reads all the time, recalls faces and matches them to facts. The limits are on what is kept and what is said aloud.

These are capabilities for all of Home, not robot features (owner, 2026-12-17). Each layer owns one thing:

| Layer | Owns | Repo |
|---|---|---|
| Models | seeing, hearing, reading, fingerprints, speech | Stack |
| Shapes | every record and vocabulary, defined once | commons `spec` |
| Capabilities | identify, remember, notice, search; callable from chat, a robot turn or a package | Home |
| Behavior | what is cared about, when to speak, how to say it | Home companion: [companion presence](companion-presence-2026-12-17.md) |
| Shared body code | attention scoring, aiming, the capability registry | commons `bot-host` |
| Body | camera, microphone, motors, reflexes | each bot repo: [attention and the body](robot-attend-and-scan-2026-12-15.md) |

This note covers the first three rows.

## 2. What exists today

Checked on `origin/main` of home, stack, commons and reachy-mini, 2026-12-17.

| Need | Exists | Missing |
|---|---|---|
| One look at a robot picture | `POST /api/devices/me/vision`, one JPEG at a time (every 5 s by default, plus one on an ask), memory only | nothing |
| Objects, light, scene tags | Stack `POST /v1/images/looks` (YOLOX nano, 42 household classes) | a detailed look (answers 422) |
| Rooms and things in a place | place memory: tables, survey, matching, word lookups | things outside a place (I2) |
| Enrolled faces | Home matches on the hub (YuNet and SFace); not in the Stack | faces with no enrollment, performers (I4) |
| Sound classes | Stack `POST /v1/audio/events`, 12 classes, 4 s; Home hears only while a robot's or hub device's voice socket is open | a bench (`SCENE-SOUND-BENCH-01`) |
| Songs | library fingerprint, then AcoustID and Shazam lookups; now-playing for Home's own player is partly built | "what is playing" from Home Assistant |
| Reading text | document scans only (`runRapidOcr`) | reading a camera picture; no Stack route |
| Chat uploads | pictures, sound and documents | video; use of Home's memory (I8) |
| Cameras | a Home Assistant client (states and actions) | any camera picture or event |
| Languages | English, plus Spanish for the interface and written adult replies | Brazilian Portuguese anywhere; language detection; a non-English voice |

Not found anywhere: the investigate loop, thing and logo memory, performer lookup, a fingerprint route for anything but places, body pose, and video understanding.

## 3. Sources and one intake

A source declares what it can do, and the loop plans only with that.

| Source | See | Hear | Aim | Over time |
|---|---|---|---|---|
| Robot | yes | yes | head and body | one picture at a time (R1) |
| PTZ camera | yes | if fitted | pan, tilt, zoom | yes |
| Fixed camera | yes | if fitted | no | yes |
| Stored still | yes | no | no | no |
| Chat upload | yes | if it has sound | no | only a video |

1. A source hands the intake a picture or sound with a time and its source id.
2. Nothing downstream knows whether that came from a robot, a camera, a file or a chat.
3. A video is split into changed frames (a scene filter and a picture hash, no model) and its sound track.
4. A chat upload runs only what its owner's question needs, may use what Home remembers and teaches Home nothing unless the person says so (I8).
5. An admin adds any camera that is not a robot (I7). The camera adapter is a body half: judgment stays in Home and models in the Stack.

## 4. Know it once

Work goes up a ladder and stops at the first rung that answers:

1. Nothing changed since the last picture (hash): do nothing.
2. The same thing is in the same spot: keep the answer.
3. Its fingerprint matches something remembered: recall the facts.
4. Only an unknown thing gets reading, description and search.

Each remembered fact carries the date it was learned. A fixed fact ("that is a PlayStation 5") is never researched again. A changing one (a price, what is on now) is checked again only when asked and old. A person's correction replaces what Home thought.

What may be kept, all encrypted like a face print and all visible to an admin, who can forget any of it:

| Memory | Holds | Never holds | Rule |
|---|---|---|---|
| Thing | kind, brand, model, dated facts, a fingerprint | a picture, a person, a private screen | I2 |
| Logo | brand name, a fingerprint | the picture or crop | I2 |
| Face | a face print and a name for household members, people met at home and performers | the picture | I4 |

Everything else (frames, sound, transcripts, screen text, the evidence list) lives in memory and is dropped (I2).

## 5. The checks and their models

Published speeds are mostly from NVIDIA GPUs, so each choice is benched on the hub before it is kept. A license below is the license of the weights, read on the model's own page on 2026-12-17.

| Job | Today | Plan | Weights license |
|---|---|---|---|
| Objects | Stack look, YOLOX nano and small | keep; RF-DETR nano is the alternative if YOLOX misses too much | YOLOX code is Apache 2.0 and its weight files carry no separate statement; RF-DETR nano Apache 2.0 |
| Fingerprint | Stack, DINOv2 base, places only | one general route on the same model; bench DINOv2 small (22 million parameters) | Apache 2.0 |
| Sounds | Stack, zipformer audio tagging | keep; [CED-tiny](https://huggingface.co/mispeech/ced-tiny) (6.7 MB as ONNX) only if the bench fails | both Apache 2.0 |
| Speech | Stack: Moonshine tiny (English) by default; Parakeet v2 and v3 pinned | [Parakeet v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) with its language detection | CC BY 4.0, credit required |
| Songs | Home: library fingerprints, AcoustID, Shazam | keep, through `identifySong` only | Chromaprint is LGPL 2.1 |
| Text | Home RapidOCR for documents | one Stack route; Apple Vision on the Mac; bench against RapidOCR and keep one | system framework |
| Faces | Home, YuNet and SFace | keep | YuNet MIT, SFace Apache 2.0 |
| Describing | Stack vision role, Qwen3-VL 4B and 8B | 4B, on rung 4 only | Apache 2.0 |
| Body pose | none | see section 11 | |

Three license facts need the owner (see the plan's decisions): AcoustID's free lookup service is for non-commercial use; the SFace authors trained on data that includes MS-Celeb-1M, which Microsoft withdrew; and Parakeet needs a credit line.

Words-to-picture matching (SigLIP 2 B/16, Apache 2.0) is added only if a fingerprint and a word search together fail a bench.

## 6. The investigate loop

Home reads screens, names performers and listens for titles without being asked (I1). An ask ("turn to the TV, what is this?") adds aiming and the full loop. Each pass:

1. Pick the cheapest check that could change the answer.
2. Run it and add the result to an evidence list held in memory.
3. State a guess, its confidence and what supports it.
4. Stop when confident, or at 6 passes or 45 seconds (first values, to be benched).

Check order, cheapest first:

1. Ask what is playing: Home's now-playing report, or a Home Assistant media player.
2. Read text, captions and logos on the screen (after the private screen check below).
3. Transcribe a few seconds of dialogue.
4. Classify the content from several frames and the sound (film, sport, news, code, document).
5. Search the web with words only.
6. Look for a performer (section 8).

The vision model is never asked for a title. It lists what is visible and writes a search query, and Home's own search runs it. Small models guess titles badly when asked outright.

An answer may be partial: "An action film. I could not get the title." It never presents a guess as a fact, and it says what it could not do.

| Target | Evidence | Limit |
|---|---|---|
| Film or show | player state, title card, dialogue search | a short clip may not be enough |
| Music | player state, then `identifySong` ([music identify](music-identify-2026-11-13.md)) | library first; an outside lookup only when `music.identify.online` allows it |
| Printed or screen content | text reading, then type ("a Python script") | small or angled text fails |
| Logo or brand | logo memory, then words (section 9) | say "looks like" |
| Fire or smoke | several pictures, a smoke alarm sound | "check the room", never "fire" or "safe" |

### Limits on what is taken in unasked

The first version of this note left three gaps. Each is now a requirement.

- **Private screens.** I5 and I6 forbid saying or searching anything from a private screen (messages, mail, accounts, documents, passwords). So one look first sorts a screen as media or private, and an unsure result counts as private. A private screen is not read, searched, remembered or described beyond "a screen".
- **Room speech.** Transcribing dialogue would also transcribe people talking. Dialogue is transcribed only while the sound tagger reports `music_tv`, for a few seconds, from the loudspeaker's direction where the source can tell ([hear over media](hear-over-media-2026-12-15.md)). The transcript is dropped when the check ends.
- **Words that leave.** One function builds every outside query from the evidence list. It takes words only, and never a description of a person or text from a private screen (I5, place memory P4).

## 7. Languages

English, Spanish and Brazilian Portuguese are required. Others come as the models allow.

1. Every transcript and piece of read text carries its language.
2. The original words are kept for the answer and translated only when needed.
3. Home answers in the asker's language: "That sign is Japanese. It says no entry."
4. When detection is unsure (two words, mixed speech), it says so.

| Job | State | Next |
|---|---|---|
| Speech | Parakeet v3 is pinned, but no code detects a language and long files are English only. The model card says its Portuguese training data is European | bench with Brazilian and Latin American speakers; Whisper large v3 turbo (MIT, pinned for music) is the fallback |
| Text | Apple Vision lists `es-ES` and `pt-BR`; automatic detection works only at its accurate level | pin the language when it is already known |
| Spoken reply | every voice is English | find and bench a Spanish and a Brazilian Portuguese voice; a native speaker judges |
| Interface and replies | `en-US`, `en-GB`, `es`; Spanish reply guidance covers written adult turns only | add `pt-BR`; cover spoken turns |

## 8. Performers and people

For a face in a film or show, the face never leaves the home.

1. Narrow the title with the loop.
2. Fetch the cast list and public headshots by searching the title in words.
3. Compare the face on screen with those headshots on the hub, in memory.
4. Report a name only above a benched threshold. Drop every face picture and headshot when the request ends.
5. Keep the name, the facts and a face print of the performer, so the next time is recall (I4).

With no title, the loop tries other clues (a channel logo, a character name). If none works, Home says it cannot tell who that is.

A performer print is matched only against a face on a screen or in published media. A live person is named only from a household print or a print learned at home. Rule I4 also lets Home learn a person met at home from a face and a spoken name, with no enrollment.

Open before any build:

- **Headshot source.** None is chosen. The source's terms must allow this use, and V1 bars any live video service.
- **Consent for people met at home.** Not asked, by the owner's decision of 2026-12-17 (RULES.md I12). The "Saying yes" steps in section 8 no longer apply; "forget me" and the admin switch stay.
- **Law.** Face prints are biometric data, and some places regulate keeping them (Illinois and the European Union, for example). The owner should decide whether that needs advice before other homes get this.

### Getting to know a person

A person learns someone over time: a face, then a voice, then a name, then what they are like. Home should do the same, and most of the parts exist.

| Part | Today |
|---|---|
| Enrolled faces, and naming them in a robot's picture | built (rule "Robot vision", `robotFaces.ts`) |
| Voice enrollment and a "same voice" check in a signed-in session | partly built (`voicePrints.ts`, `voiceMatch.ts`; VOICE-MATCH-01 is still open) |
| A voice heard before, with no name | built (A6, ATTENTIVE-04) |
| Naming an enrolled person by voice on a robot | not built (ROBOT-VOICE-ID-01) |
| Learning a new person with no enrollment | not built; I4 covers faces, voices are covered by I12 |

The ladder:

1. **Stranger.** A face or voice with no match. Nothing is named.
2. **Seen again.** The same unnamed face or voice comes back. Home knows that much and no more. Today that lasts only as long as the scene, because a face is dropped within seconds (I2, robot vision R1); remembering an unnamed face for longer is allowed by I13. Nothing about an unnamed person is written to disk, and a voice is forgotten as A6 says. A face print is kept only once a name is learned (I4).
3. **Linked.** A face and a voice are one person only when they are seen speaking, more than once.
4. **Named.** Someone says the name ("this is Sam"). The person can correct it, and the correction wins.
5. **Known.** What they say about themselves becomes memories on that person, through the memory system Home already has. No second memory store.

Recognition only names. It never raises an age band, opens anyone's memories or authorizes an action. A wrong merge of two people can be split, and forgetting a person removes their prints and the link. A household member's prints follow today's opt-in. A child is learned only with a parent's yes.

### Saying yes, saying no, being forgotten

Superseded on 2026-12-17: no consent is asked (RULES.md I12). Only the switch, "forget me" and expiry below still apply.

A guest has no account, so all of this works by voice, with no screen. It is how rule I12 works.

1. Learning new people is a household switch, off until an admin turns it on.
2. Nothing is kept when Home first meets someone. After a name is said, it asks that person: "Nice to meet you, Sam. Should I remember your face and voice?"
3. Only a clear yes keeps anything. No answer, a no or an unclear answer keeps nothing.
4. After a no, Home does not ask again during that visit. It keeps no print of the refusal.
5. For a child, the yes comes from that child's own parent or guardian, never from the child, and never from a parent of another family. A household child needs a parent in the household. Without that yes the child is not learned. Someone whose age is unsure is treated as a child.
6. "Forget me" works at any time for anyone learned this way. It removes the face and voice prints and the link between them. Memories recorded under the name go too, unless the household member who told Home something asks to keep their own note. A household member's enrolled prints and memories are not removed by voice; they follow today's account controls.
7. "Don't learn anyone today" pauses learning for guests.
8. An admin sees every person learned this way, with when, and can forget any of them. A guest not seen for 12 months is forgotten (a first value).

A yes is not enrollment: there is no photo session and no voice script. A television or a phone call is never asked and never learned.

## 9. Logos

1. The vision model finds a logo and Home crops it, in memory.
2. Home checks the logos it remembers. A match ends here.
3. The vision model reads any text on it and describes it in words.
4. Home searches with those words only.
5. It compares the logo pictures that come back with the crop, on the hub.
6. On a match it remembers the brand and a fingerprint. Without one it says it does not recognize the logo.

An admin can also teach a logo directly: show or upload it and name it. Home keeps the name and the fingerprint and drops the picture, as I2 requires. A folder of saved reference pictures, as one outside suggestion proposed, would break I2.

No dedicated logo detector with a usable license was found, so the vision model finds the region. A plain symbol with no text is the weak case. Bench about 20 household logos before building past step 3.

## 10. Cameras

Cameras come second, after the loop works on a robot and in chat.

- **First source.** A camera Home Assistant already exposes: Home asks for one picture when it needs one. No stream code in Home.
- **Fast alerts.** [Frigate](https://github.com/blakeblackshear/frigate) (MIT) already does motion, detection, tracking, zones and PTZ tracking. Where a household runs it, Home takes its events through Home Assistant and builds none of that. Home does not ship Frigate: on a Mac it runs only in a container.
- **An alert is not a threat rating.** A knife in a kitchen is usually cooking. Alerts go out only through the gated paths of ambient sensing A3, and repeats are held until the thing leaves or changes.
- **Recording.** Frigate can record, and I2 and I7 say Home writes no camera frame to disk. Whether Frigate still sends events with recordings and snapshots off is not documented, so it is tested before anything depends on it.
- **Not designed.** Who receives a camera alert, and which alerts exist by default.

The robot is not a camera for this: R1 allows it one picture at a time.

## 11. Actions and posture over time

Not built. Rule I14 allows a few seconds of frames in memory for this, which R1 and I2 otherwise drop.

Some answers are not in one picture: getting into a car and breaking into it look alike in a still. The plan is a window of a few seconds held in memory, 4 to 8 frames cropped to the person and the object, described by the vision model, then dropped. A worrying action needs two windows in a row to agree, and is reported as "check this", never as fact.

Posture (standing, sitting, lying, still) is the cheaper signal and serves falls and sleep:

- No pose model ships today. An experiment in November 2026 drew stick figures from five models and was never committed.
- Of those five, ViTPose+ base and MoveNet Lightning have Apache 2.0 weights and are the candidates. Apple Vision's body pose needs no weights but missed the body in 10 of 30 frames in one test.
- Turned down: RTMW (its training data bars commercial use), YOLO11 pose (AGPL-3.0 weights, already ruled "never the silent default") and MediaPipe on the robot (crash and memory leak reports on this chip).
- Pose runs on the hub. On the robot's computer MoveNet Lightning takes about 95 ms a frame on all four cores, by TensorFlow's own figure.
- A fall read from drop speed needs many frames a second, so it works only on a camera stream. From a robot's one picture every 5 s, Home can still tell "was upright, now lying and still".
- Closed eyes need a face about one meter away or closer, so sleep is judged from posture and stillness.

Bench body landmarks against the vision model before choosing: one robot app's author found small vision models scored at chance on actions.

## 12. Awareness

"I am in a kitchen, it is night, it must be winter" is existing facts, joined. Room and indoor or outdoor come from the scene and the look. Night comes from the hub's clock and the light level. Season comes from the date and the home's location. A picture that disagrees (snow in July) is worth saying, not believing.

## 13. What the rules allow

[RULES.md](RULES.md) is the authority and is not copied here.

| Part | Rule state |
|---|---|
| Sections 3 to 9 | allowed by I1 to I8 |
| Cameras through Home Assistant | allowed by I7 |
| Moving a camera or body unasked to watch | allowed by I9 |
| A window of frames, posture kept between looks | allowed by I14 |
| Sending a crop out when local matching fails | stills of a TV only, under I18; other crops turned down |
| Camera recording by Home | turned down by the owner (D8) |

Rules that bound all of it: V1 (no live video service), `robot.vision` and `device.ambient` decide what may see and hear, and child and teen gates apply to what is fetched and said (I6).

## 14. Turned down

- Sending a face to a reverse face search: a picture leaves the home, and it works as well on a neighbor at the door.
- [MobileCLIP2](https://huggingface.co/apple/MobileCLIP2-S0): its license bars use in a product.
- [VideoMAE](https://huggingface.co/MCG-NJU/videomae-base-finetuned-kinetics) action weights: CC BY-NC 4.0.
- DINOv3: a custom license with an access request and field-of-use terms.
- Training a logo recognizer on a public set: [WebLogo-2M](https://weblogo2m.github.io/) and QMUL-OpenLogo are for academic research only, and LogoDet-3K states no license.
- A second song identifier, and any camera detection code of ours while Frigate covers it.

## Supersedes

Nothing. The companion, interactive mode and scenario sections that were here moved to [companion presence](companion-presence-2026-12-17.md).
