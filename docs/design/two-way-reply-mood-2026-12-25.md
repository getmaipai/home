---
title: "Which message carries a reply's mood to a robot on the two-way socket"
type: decision
audience: developer
status: proposed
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
