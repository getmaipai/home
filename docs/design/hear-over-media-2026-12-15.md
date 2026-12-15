---
title: "Hearing a person over media: options, offline bench and build order (2026-12-15)"
type: reference
audience: developer
---
The hub gets one mixed transcript, so a video beside the robot can drown the person. Best first step: use the robot's known loudspeaker direction to steer the microphone beam away from it. Then cut the mixed text into voices and answer only on a face cue. Otherwise offer, never answer.

Design note, never published. Status: proposed, nothing built. Bench is synthetic; the real test is in section 6.

## 1. What exists today

- **Robot** (`spark/home_client.py`): records 2 channels at 16 kHz from the Reachy Mini Audio card, keeps channel 1 (the chip's echo-canceled output, one beam), sends it to `/api/voice/duplex`. Direction comes from the chip's `/api/state/doa` five times a second. Raw per-microphone audio is not sent. Faces and bearings go as `source_evidence` v1.
- **Stack**: speech to text; `/v1/audio/speaker-embedding` (TitaNet small, 192 numbers); diarization (pyannote segmentation 3.0 plus TitaNet) on transcription jobs only, not on the live stream. No source separation for speech. Demucs exists for music stems.
- **Home**: `robotSourceEvidence.ts` (face at voice, empty direction counts as a suspected loudspeaker), the offer state (`robotAddressedOffer.ts`), and `voiceMatch.ts`: compares one person's voice with that person's own samples, off by default, a person's own opt-in.

## 2. The bench (synthetic)

Four clips written with macOS `say` to files (nothing played): two person clips, two media clips, 16 kHz mono, plus 2 mixes each at 5 levels. Stand-in for the Stack: faster-whisper tiny.en on CPU. No recordings of real people exist in Home or the Stack test data (the Stack's diarization models in this checkout are 1-byte test stubs), so nothing here uses a real voice. Script and numbers: `data-scratch/hear-over-media-bench/`.

| Person level over the video | Person's words heard | Transcript words that came from the video |
|---|---|---|
| +10 dB | 95% | 40% |
| +5 dB | 94% | 40% |
| 0 dB | 47% | 49% |
| -5 dB | 18% | 75% |
| -10 dB | 16% | 82% |

Each row averages 4 mixes. The person speaks 1.5 s into the video. Alone, every clip is heard 100%. The video share is high even at +10 dB because the video runs longer than the person.

Array test, 4 microphones on a 3 cm circle (an assumption, not the measured Reachy layout), person at 0 degrees, video at 60 or 150 degrees, no room echo, 0 dB mix, one clip, so recall is noisy:

| Beam | Gain of person over video | Person's words heard (60 / 150 deg) |
|---|---|---|
| One microphone | 0 dB | 50% / 55% |
| Delay and sum toward the person | 0.2 / 0.4 dB | 75% / 90% |
| Null toward the known loudspeaker | 6.1 / 11.3 dB | 100% / 100% |

Read it this way: a 3 cm array cannot separate by plain steering (0.2 to 0.4 dB). Placing a null on a direction that is known does (6 to 11 dB), but this is the best case: no echo, exact direction, exact geometry. Speech to text ran at 0.02 times real time, so cost is not the problem.

## 3. The candidates

| # | Needs from robot | From Stack | From Home | Memory and delay | Cannot do | Privacy |
|---|---|---|---|---|---|---|
| 1 Diarization or separation | Nothing new | Streaming diarization (today jobs only); separation model for speech does not exist in the catalog | Cut the audio by speaker, one transcript per voice | Models are small (TitaNet is about 6 M parameters, from its model card, not measured here); segments need 1 to 3 s of speech, so about 1 s added delay | Two voices at once inside one turn; a person and a video sound alike | Voices are not stored; no identity |
| 2 Known household voices | Nothing new | Embedding route, exists | `voiceMatch.ts` exists, but its consent text says "only to check it is really you" | One embedding call per segment, about 10 s timeout today | Guests, children (excluded by code), a hoarse or whispering person | Voice prints. Using them to pick a person out of a room goes beyond the opt-in as written |
| 3 Beam and direction | Raw 4 microphone audio (the chip sends only its beam); or chip settings to steer and null | Nothing | Pass the loudspeaker bearing back to the robot | No model; a few ms | Most rooms: echo and a 3 cm array limit it; the chip's own firmware may already do some of this | None |
| 4 Face at voice and lip cue | Faces, bearings, a lip-motion fact | Nothing | Exists (face at voice); lip cue is new | Free | Person not in view; face turned away | No picture leaves the robot; no name |
| 5 Echo cancellation | n/a | n/a | n/a | n/a | Never applies: the video plays on another device, so no reference signal exists. The chip already cancels the robot's own speech only | None |
| 6 Hybrid | 3 + 4 | 1 | 2 as an optional extra, 6 below | Sum of parts | Not a single case | See rows 2 and 4 |

## 4. What the gate does when it hears only a mixture

Offer, never answer. If the transcript has words from two sources (a second voice segment, or an empty or known-loudspeaker direction in the same window) and no face is at the voice, the gate may offer once (the existing offer state: robot looks up, the person says it again or holds a look). It never answers an unattributed mixture. This matches the 2026-12-15 fix that stops the video being answered.

## 5. Recommendation and build order

1. **Tell the robot where the loudspeaker is.** Home already marks directions that never had a face. Send them back as "do not steer here". Whether the chip lets Spark set a null direction is unknown; step 1 is a read of the chip's firmware settings (`spark/mic-firmware.sh`). If it can, this is the 6 to 11 dB row for free. Owner: robot, then Home.
2. **Face plus voice-segment cue.** Keep the person's own text by the face-at-voice rule when the transcript has two segments. Needs streaming diarization in the Stack (candidate 1), cut on direction changes first because the robot already sends them.
3. **Offer on mixtures** (section 4), already built; wire the second-source fact into it.
4. **Raw 4-channel audio** from the robot only if steps 1 to 3 fail the recording test. It costs about four times the upload bandwidth and a model on the hub.
5. **Voice prints** last, and only after the BLOCKED item below.

## 6. What Jesse records once (10 minutes)

One line on the Mac Studio, robot kit asleep: `bash /Users/jessetorres/Developer/github.com/getmaipai/home/data-scratch/bin/record-over-media.sh`. It records five 60 s takes of the robot's microphone and its direction readings: the video alone, Jesse alone, both at normal volume, both with the video 30% louder, and Jesse talking to another person with the video on. It prints each instruction. The folder holds Jesse's voice, so delete it afterward. We then run the bench script on those takes and check: words heard in take 3 and 4 against take 2, whether the direction reading separates the two sources, and whether the face cue picks Jesse. Not run: the script needs the robot key and a room, and no sound may play now.

## 7. Parked

- BLOCKED, rule or architect verdict: candidate 2 (matching a voice against a household's prints to choose who is speaking). `person.voice.match` is a person's opt-in to confirm themselves; this use is wider and runs on every room utterance. It touches a consent and privacy rule, so nothing is built.
- BLOCKED, hardware: the recording in section 6.
- Not measured: real diarization and TitaNet numbers (models are not on this machine; the downloads are pinned in the Stack catalog and were not fetched), reverberant rooms, real microphone geometry.
