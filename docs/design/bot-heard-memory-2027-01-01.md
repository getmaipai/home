---
title: "A bot saves what it heard only with evidence that a person said it"
type: decision
audience: developer
status: accepted
date: 2027-01-01
---

Speech a bot's microphone hears is saved to household memory only when Home has independent evidence that a live person in the room said it to the bot. One module decides, once per heard line. The bot still answers; only the save is withheld.

# A bot saves what it heard only with evidence that a person said it

## Context

A bot's microphone hears the television, the radio and every other loudspeaker as well as people. In a live test on 2027-01-01 a bot took a television's speech as the owner's. The owner's decision the same day: a bot never saves a memory from speech unless enough independent evidence says a live person said it to the bot. Seeing the speaker is one way. Another is two cues together: the owner says the bot's name and "I love this movie" while Home already knows what is playing.

Home had no single place for this. Nine code paths can save something a heard line says: the memory judge, the `remember` tool, the who-is-this answers, the mention lookup, and five learning steps that run as soon as a line is heard. The learning steps ran before Home decided whether the line was meant for the bot at all.

## Decision

`backend/src/lib/heardMemoryGate.ts` owns the rule. `decideHeardMemory` is pure: cues in, verdict out, in this order.

1. The bot's own voice is refused (`own_voice`).
2. A live face at the voice is allowed (`face_at_voice`), whatever else is in that direction.
3. A line the room map labels as a screen is refused (`source_screen`), whatever its words say.
4. The bot's name in the line counts with one more cue: a known voice (`name_and_voice`), the wake direction (`name_and_wake`), or identified content (`name_and_content`).
5. The name alone is refused (`name_alone`). So is everything else (`no_evidence`).

A loudspeaker can say the bot's name, so the name never counts by itself. A known voice without the name or a face is also refused: a recording of a household member is still a loudspeaker.

The cues come from modules that already own them: the source label and wake direction from `robotSourceLabel.ts`, the face from `robotSourceEvidence.ts`, the voice from `voiceMatch.ts`, the name from `robotAddressed.ts`. Identified content is a title Home read off the screen in the last minute or one a media player reports. It is looked up only when the name is in the line and nothing stronger has decided.

The verdict is kept per turn id, in process memory, as two tokens. Every robot-surface turn gets one; a turn that arrives with none is `no_evidence`. Each write site asks `heardMemoryRefusal(turnId)`:

| Write | Where it asks |
|---|---|
| Memory judge queue | `conversationHistory.ts` `logTurn` marks the turn `skipped`, which survives a restart |
| Any stored record, tool or judge | `memoryIngestion.ts` `ingestMemory` and `supersedeMemory`, by the record's source turn |
| People and relations from a who-answer | `turnMachine/nodes/commands.ts` |
| Recallable episodes of the turn | `conversationHistory.ts` `logTurn`; the line stays in the transcript |
| The guise event record | `impressionTool.ts`, through `identified` from `nodes/tool.ts` and `turnNext.ts` |
| Mention lookup | `turnMachine/turnNext.ts` |
| Learning steps on the socket | `duplexDeps.ts`, from the same verdict before the turn exists |

Typed chat and the web app never get a verdict, so nothing changes for them.

The plain turn route (`POST /api/turn`) carries no room-map label, so it cannot tell a screen apart. There the verdict comes from the bot's own source evidence and speaker evidence only, and identified content is not a cue.

The robot turn record shows `mem:allowed:<reason>` or `mem:refused:<reason>` for each line, and a refusal writes one counted log line with the reason token. Neither holds words, a name or a title.

## Consequences

- Television speech no longer reaches memory, learned facts or people records, including through the learning steps that used to run on lines the bot did not answer.
- A person out of the camera's view must say the bot's name, and Home must know their voice, the wake direction or what is playing.
- Whose memory a save goes to is unchanged. The standing rule still applies: an unknown speaker reaches no person's memory. The name with identified content passes this gate, but a speaker Home cannot name still saves nothing.
- A turn that used words heard from the television is still never read by the judge (rule I1). A remark made right after television dialogue is therefore not saved while reaction following is on.
- The verdict lives in process memory. A refused turn restored from a backup (`partialRestore.ts`) gets its episodes back, because the restore cannot know why the turn was skipped.
- No rule in `RULES.md` changes. No word list reads the line: identified content counts when it exists, not when the wording points at it.

## Alternatives we turned down

- **A check in each writer.** Nine copies of one rule drift apart. The writers now share one verdict.
- **A database column for the verdict.** The judge queue already has a durable `skipped` state, so a migration adds nothing.
- **A wording check that the remark refers to the content.** The org rule on word lists asks for a counter and a corpus row per list, and such lists grow. On the socket the screen label and the speaker rule cover a television that says the name; the plain route does not use the cue.

## Supersedes

- The learning steps in `duplexDeps.ts` (`hearLine`, `rememberForSpeaker`, `hearForMeeting`, `hearIntroduction`, `noteHeardFact`) no longer run on a voice match or the words alone. They follow the verdict.
- A robot turn with confirmed speaker evidence no longer saves by that alone. Speaker evidence still decides whose memory; this rule decides whether anything is saved.
- No earlier design note or backlog item decided this, and no rule changes.

## Where to read more

- [One source label per heard line](source-from-room-map-2026-12-31.md), the label this rule reads.
- [Robot turn record](robot-turn-record-2026-12-21.md), where the reason tokens appear.
