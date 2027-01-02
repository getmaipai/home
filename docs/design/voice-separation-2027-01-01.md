---
title: "Voice separation for a busy room"
type: reference
audience: developer
status: proposed
date: 2027-01-01
---
# Voice separation for a busy room

When a television or other people talk over the person who woke a bot, Home separates the utterance into voices and keeps the waker's stream. It runs only when the room is busy and is used only when a voice match is strong. Nothing is built.

Design note, proposed. It follows the "Separation options" table in [near and far voices](near-far-voices-2026-12-31.md). Separation cleans words only. Whether a live person spoke is still decided by source evidence (room map, face at the voice), as in [sound source from the room map](source-from-room-map-2026-12-31.md). Replies still require a wake word.

## What was measured

**Synthetic.** Computer voices in a simulated room (0.45 s echo), person 0.6 m from the microphone, television 3 m away, 12 mixes, transcribed by Whisper small.en. Columns are the person's level over the television.

| Option | Person's words heard at +5 / 0 / -5 dB | Television words leaked at +5 / 0 / -5 dB |
|---|---|---|
| No processing | 39% / 4% / 4% | 53% / 77% / 90% |
| MossFormer2_SS_16K, two-stream separation | 74% / 65% / 11% | 4% / 4% / 18% |
| SepFormer whamr16k | 47% / 39% / 18% | 12% / 17% / 17% |
| FRCRN_SE_16K, noise removal | 54% / 7% / 4% | 48% / 67% / 92% |
| MossFormerGAN_SE_16K, noise removal | 46% / 4% / 4% | 48% / 77% / 96% |
| VoxLock 1.4.0 with a 3 s voice sample | 47% / 25% / 18% | 4% / 4% / 11% |
| VoxLock with no sample | 58% / 32% / 7% | 23% / 46% / 86% |

The stream was chosen by cosine match between a voice embedding of each stream and a short sample of the waker (ECAPA, `spkrec-ecapa-voxceleb`). With MossFormer2 it chose the right stream in 10 of 12 mixes.

**Real room.** One Reachy Mini, its processed microphone channel at 16 kHz, one person, a television playing talk content, MossFormer2 plus the voice match against 22 s of the person alone. Distances were not measured.

| Take | Person's words | Television transcript | Match, person / television |
|---|---|---|---|
| Person near, television at normal volume | Clean, and corrected against the unseparated text | Usable | 0.70 / 0.08 |
| Person near, television louder | All recovered, one short television phrase leaked | Fragments | 0.55 / 0.19 |
| Person farther away, television at normal volume | Worse than the unseparated text | Lost | 0.10 / 0.07 |

**Speed.** On the hub's GPU (MPS) with the machine under other load: 0.8 s for a 3 s utterance and 1.0 s for 5 s. The voice match was not timed.

## Decision proposed

- **Model:** MossFormer2_SS_16K as a Stack speech role with a catalog download. Models and their dependencies live in the Stack.
- **Stream choice:** voice match to the waker. Try the Stack's existing speaker embedding first; add ECAPA only if the existing one separates worse.
- **Confidence gate:** use the separated stream only when the best match is at least 0.45 and at least 0.25 above the other stream. Otherwise keep the unseparated audio. The far take shows why: separation can make the text worse, and the match scores drop when it does.
- **Waker sample:** a voice embedding taken from wake phrases and accepted utterances of the same conversation, held in memory only. The audio itself is never retained. No enrollment, nothing stored.
- **Content identification** ("what are we watching") keeps the unseparated audio and the pictures, because separation degrades the television's stream.
- **Safety first:** safety and crisis checks, speaker evidence and other-person presence always run on the unseparated audio as well. Separation never hides words from them.

## When it runs

A bot keeps running numbers about the room and sends only numbers, never audio, while it is asleep. It computes and sends them only when that robot's `device.ambient` setting is `continual`, and never by default on a minor's or a guest's robot. They live in memory only, on the bot and on the hub. They are room readings, not per-utterance evidence, so they travel as one room-level block in the same shared `source_evidence` v2 change that near and far voices defines (commons `spec` first), behind a capability in commons `bot-host`. A body that cannot measure one sends null.

| Number | Meaning |
|---|---|
| Talk share | Portion of the last two minutes that held speech |
| Talk through the wake | Whether speech continued up to and after the wake word |
| Directions | Speech from a mapped screen, or from two or more directions |
| Background level | Loudness between words |

Home decides:

- Switch on at one strong sign (talk share above about 40%, or sound from a mapped screen) or any two weaker signs.
- Stay on for about five minutes after the last sign.
- After each turn: a real second voice keeps it on longer; an empty second stream switches it off sooner.
- When off, a turn makes no separation call and gains no delay. The Stack, not Home, decides when the idle model unloads.
- Every bot turn adds machine tokens to the existing turn trace (`diagnostics.turn_trace`): on or off with the reason token, used or not, added milliseconds. Match scores and room readings are never written to disk.

All thresholds are starting guesses kept in one place.

## Supersedes

Nothing. It fills in two rows of the "Separation options" table in near and far voices ("Target speaker extraction" and "Local source separation models"), which that note left for later.

## Options turned down

| Option | Reason |
|---|---|
| Noise-removal models | They keep television speech; no better than no processing |
| SepFormer | Lower recall, and its WHAM and WSJ0 training data makes commercial use doubtful |
| VoxLock | Lower recall even with a sample; without one it locks onto the television; weight license not stated; single author |
| Always on | Adds about a second to every turn, and harms the far case without the gate |

## Not measured yet

- Added delay on the hub under normal load, and when separating in pieces while the person is still talking.
- The distance at which separation stops helping.
- Two people talking at once, and music.
- How few seconds of waker sample are enough (22 s in the room, about 3 s in the synthetic bench).
- Ending the person's turn when their stream goes quiet, instead of when the room goes quiet.
- Which of the four numbers each bot's sleeping listener can produce.
- License review of the MossFormer2 weights (Apache-2.0 tag; training data partly private).

## Build order

1. Stack: separation role, download, load on demand, latency measured on the hub.
2. Commons: the four numbers as a room-level block in `source_evidence` v2, the capability name, a tag; then the Home pin.
3. Home: the switch, the confidence gate and the turn trace tokens in the bot voice turn path, with tests that drive that path.
4. Robot: fill the numbers its listener can measure.
5. Regression takes made from computer voices, so no real voice is committed.
