---
title: "Where a heard line's save asks for the verdict"
type: reference
audience: developer
status: accepted
date: 2027-01-01
---

Every place that can save something a bot heard asks `heardMemoryRefusal(turnId)` first. This table lists each one. The rule itself is in the decision record.

# Where a heard line's save asks for the verdict

| Write | Where it asks |
|---|---|
| Memory judge queue | `conversationHistory.ts` `logTurn` marks the turn `skipped`, which survives a restart |
| Any stored record, tool or judge | `memoryIngestion.ts` `ingestMemory` and `supersedeMemory`, by the record's source turn |
| People and relations from a who-answer | `turnMachine/nodes/commands.ts` |
| Recallable episodes of the turn | `conversationHistory.ts` `logTurn`; the line stays in the transcript |
| The guise event record | `impressionTool.ts`, through `identified` from `nodes/tool.ts` and `turnNext.ts` |
| Mention lookup | `turnMachine/turnNext.ts` |
| Learning steps on the socket | `duplexDeps.ts`, from the same verdict before the turn exists |

## Where the cues come from

The cues come from modules that already own them: the source label and wake direction from `robotSourceLabel.ts`, the face from `robotSourceEvidence.ts`, the voice from `voiceMatch.ts`, the name from `robotAddressed.ts`. Identified content is a title Home read off the screen in the last minute or one a media player reports. It is looked up only when the name is in the line and nothing stronger has decided.

## The plain turn route

The plain turn route (`POST /api/turn`) carries no room-map label, so it cannot tell a screen apart. There the verdict comes from the bot's own source evidence and speaker evidence only, and identified content is not a cue.

## What is logged

The robot turn record shows `mem:allowed:<reason>` or `mem:refused:<reason>` for each line, and a refusal writes one counted log line with the reason token. Neither holds words, a name or a title.

## Where to read more

- [A bot saves what it heard only with evidence](bot-heard-memory-2027-01-01.md), the rule and its reasons.
