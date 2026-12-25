---
title: "Which message carries a reply's mood to a robot on the two-way socket"
type: decision
audience: developer
status: accepted
date: 2026-12-25
---
On the two-way socket Home sends no mood for a reply, so a robot on it shows no mood face. The host wire carried one. This note asks the architect to rule on how a mood reaches the robot, before anything is built.

## Context

On the host wire (`/api/turn`), turn events carry `cue.expressed_emotion`, and StackChan and the Reachy host turn it into a face. On `/api/voice/duplex` the only body cues are `notice`, `offer` and `relax` (`robotAddressedCue.ts`), and reply sentences carry no mood tags. Retiring the host wire for robots (see [the one-wire decision](one-voice-wire-duplex-2026-12-24.md)) removes the only mood source. Neither robot gets one on the new path today. StackChan's old tag path (`ReplyTagger`) works only when the model writes tags and is own-AI only.

## Decision

Proposed, for the architect: add one optional robot message, `{type: "cue", cue: "mood", mood: <one of the shared mood names>}`, sent before the sentence it colors, from the same turn signal the host wire used. Bots map it through the shared expression definition in commons `bot-host`. An old Home or an old bot ignores it. No bot builds anything until the architect rules.

## Consequences

- One definition of mood names, in commons spec; a bot-neutral mapping to faces in `bot-host`.
- A robot with its own AI gets moods from the model's tags through the local two-way server, sent as the same message.

## Alternatives we turned down

A second mood path per bot (tags on StackChan, signals on Reachy) breaks platform principle 1.

## Architect verdict

MOOD-WIRE-A: APPROVED (2026-12-25). The mood names are `spec/vocab/reply-moods.json` in commons (spec-v0.1.613, bot-host-v0.95.0). A robot declares the capability `reply_mood` in its hello `capabilities` list; Home sends the cue only to such a robot, once per reply, before the first sentence, and never a name Home does not know. The mood comes from the turn's own signal (happiness, sadness, surprise and anger map to happy, sad, surprised and angry; neutral, fear and disgust send nothing). The mood is the reply's tone, not a statement about a person.

Not part of this note: a `person` field on the user transcript message (MOOD-WIRE-B, NEEDS-RULE-CHANGE; parked for the owner).

## Supersedes

The line "Moods are not sent yet" in [the wire messages](duplex-wire-messages.md). Nothing else.
