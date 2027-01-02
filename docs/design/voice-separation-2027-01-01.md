---
title: "Voice separation for a busy room"
type: reference
audience: developer
status: accepted
date: 2027-01-01
---
# Voice separation for a busy room

Home keeps the waker's voice when a television or people talk over it. It is on by default for an adult's bot, runs only in a busy room and is used only on a strong voice match. Home part and the room readings wire built, not landed.

Design note. The room numbers from the bot are not built. It follows the "Separation options" table in [near and far voices](near-far-voices-2026-12-31.md). Separation cleans words only. Whether a live person spoke is still decided by source evidence (room map, face at the voice), as in [sound source from the room map](source-from-room-map-2026-12-31.md). Replies still require a wake word.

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

**Waker sample and shares** (computer voices). A sample taken from mixed audio let the gate pass the right stream 0 of 36 times and the television 18 of 36; a clean sample passed the right stream 26 of 36 and a wrong one 0 times. The smaller stream's share of a clip was at most 0.122 on clean clips and at least 0.133 on mixes (two voices within 10 dB, or the second 5 dB over); a second voice 15 dB or more under reads as clean.

**Speed.** Through the Stack route `POST /v1/audio/separate` over loopback, on an M5 Max's GPU with the machine heavily loaded (load average 32 to 43), computer voices, no voice match:

| Clip | Median | Worst | First call |
|---|---|---|---|
| 3 s | 0.9 s | 1.2 s | 3.5 s |
| 5 s | 0.9 s | 1.1 s | |

Peak memory of the worker was 3.7 GB (a 15 s clip), 0.6 GB warm and idle. On the processor instead of the GPU a 3 s clip took 12.6 s, so it is not used. The voice match was not timed.

## Decision proposed

- **Model:** MossFormer2_SS_16K as a Stack speech role with a catalog download. Models and their dependencies live in the Stack.
- **Stream choice:** voice match to the waker. Try the Stack's existing speaker embedding first; add ECAPA only if the existing one separates worse.
- **Confidence gate:** use the separated stream only when the best match is at least 0.45 and at least 0.25 above the other stream. Otherwise keep the unseparated audio. The far take shows why: separation can make the text worse, and the match scores drop when it does.
- **Waker sample:** up to three voice prints of the bot's talker, held in memory per bot. The audio itself is never retained. No enrollment, nothing stored. See "Who joins the waker sample".
- **Content identification** ("what are we watching") keeps the unseparated audio and the pictures, because separation degrades the television's stream.
- **Safety first:** safety and crisis checks, speaker evidence and other-person presence always run on the unseparated audio as well. Separation never hides words from them.

## Installing it

The part is not in a default tier. The first busy room for a bot that qualifies asks the Stack to install it, at most once a day for the hub, off the turn path. Quiet rooms never ask, and their one-voice checks run only once the part is installed. Until then the words are used as heard.

## When it runs

Separation is on by default: it is active whenever that bot's `device.ambient` is `continual`, which is a bot's default. A minor's or guest's bot defaults to `none`, so it is off there. There is no new setting. It also needs the household switch `house.ambient.enabled`.

Until the bot sends the room numbers below, the one sign Home has is sound from a mapped screen: a line from that direction switches separation on from the next line.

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
- Every bot turn adds machine tokens to the existing turn trace (`diagnostics.turn_trace`). Match scores and room readings are never written to disk.

| Token | Meaning |
|---|---|
| `sep:off:quiet`, `sep:off:ambient`, `sep:off:not_robot` | No call: the room is quiet, the bot is not at `continual`, or the device is not a bot |
| `sep:on:talk_share`, `sep:on:screen`, `sep:on:two_signs` | The switch was on, and why |
| `sep:used` | The turn got the waker's words |
| `sep:kept:weak`, `sep:kept:no_sample`, `sep:kept:too_long`, `sep:kept:unavailable` | The turn kept the unseparated words |
| `sep:kept:safety` | Kept because only the unseparated words raised a safety or crisis check |
| `sep_ms:<integer>` | Milliseconds spent on separation |

## When the words are kept as heard

- The microphone's own words carry a safety or crisis hit: the line is not separated, and it does not wait behind an earlier line either.
- The robot's name is in the microphone's words but not in the separated ones.
- The matching stream holds under 35% of the clip.

## Who joins the waker sample

A line joins only when all of these hold:

1. It is the first accepted line after a wake (wake word, antenna or a held look), so it is the voice that woke the robot. A follow-up line never joins, whoever says it.
2. It was answered, and its source is a person: never a screen, the bot's own voice or an unknown source.
3. It is one voice: after the answer is under way, Home asks the Stack to separate the clip, and the smaller stream's share is under 0.10. If the Stack cannot answer, it does not join.
4. Once a sample exists, the line's voice matches it at 0.55 or better. Another voice neither joins nor replaces it.
5. The sample holds fewer than three prints, and the line was not a busy-room line whose separation was not strong.

A line also never joins when the speaker check says the voice is not the enrolled person's, or when a known voice is a minor's or a guest's. A voice nobody enrolled is not covered: on an adult's bot, a child or visitor who wakes the bot and speaks alone can become the sample until weak results drop it.

The check runs only for a bot set to `continual`, also in a quiet room, so that a clean sample exists before the room gets busy. Once the sample holds three clean lines no more checks run, so the model is not loaded for quiet rooms, until the sample expires or is forgotten.

Five weak separated turns in a row, with no strong one between, drop the sample: it is probably not of the people who use this bot.

## How long it is held

Home holds a voice print for each bot in memory, for up to 7 days unused, to choose the waker's words. It is never written to disk or a log and never carries a name. It is dropped when the bot is removed, when it stops listening all the time, and on every restart. Rule A6, as amended 2027-01-02, allows this.

## Which stream is used

The matching stream is used only when it holds at least 0.2 of the clip. The Stack levels both streams alike, so loudness cannot tell a near voice from a far one. The transcript of the chosen stream is waited for at most 4 s, then the unseparated words are used.

## Limits

- The sample is per robot, not per call. When two people talk at once near the robot, it may still follow the voice it knows rather than the person asking.

- A line at the 10 s audio cap is not separated, because its start may be missing.
- The waker sample never comes from wake phrase audio. A bot with no sample yet never has its words separated.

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

- Added delay on the hub under normal load, the voice match included, and when separating in pieces while the person is still talking.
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
