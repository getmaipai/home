# Overheard, then addressed: a look turns what it just heard into a question (2026-12-23)

**Type:** design note (proposed). **Summary:** while a robot waits for its wake word it keeps the last few seconds of sound in memory only. If the person who spoke then looks at it, the robot takes what that person just said as the start of the turn and answers, or asks if it was meant for it.

Owner request (2026-12-23, after testing look to wake): say "is it supposed to rain" to the room, then look at the robot on "rain" or a second after. A person who is stared at asks themselves whether what they just heard was for them. The robot should too.

## Behavior

1. **Hear.** In the wake-word state the robot keeps a ring of the last 12 s of microphone audio, in memory only, with a voice-activity mark and the sound's direction for each stretch. Nothing is written, uploaded or transcribed while it only sits there.
2. **Look.** Look to wake (or any wake) starts the turn as today.
3. **Choose the clip.** The robot picks the latest stretch of speech that (a) ended no more than 4 s before the look began, or was still going when it began, (b) started no more than 10 s before the look, and (c) came from the looker: its direction matches the face's bearing within 25 degrees, and the voice matches the face's person when that person is enrolled.
4. **Skip what is not a person.** No clip when media is playing (existing media-audio sense), when the stretch matched the TV direction, in quiet hours, or when the speaker is a child or unrecognized and the strict "facing me" test fails.
5. **Send and judge.** The clip goes first in the turn, flagged `overheard`. Home runs the existing addressed judge on its transcript with the room context. Clear (a question, a request, the robot's name): answer as if it had been said after the wake. Unclear: the robot nods and asks "Were you talking to me?" instead of answering. Not for it (talk about someone else, on a call): drop it and say nothing.
6. **Forget.** The ring is cleared on sleep, on quiet hours starting, and when the turn takes the clip. Taken or not, the clip is never stored beyond the turn's normal record.

## Where each part lives (no duplicates)

| Part | Home |
|---|---|
| Ring, speech marks, clip chooser | commons `bot-host` presence policy `overheard` (pure, shared by every bot); body only feeds audio and direction |
| Direction and face bearing | existing source evidence (`robotSourceEvidence`, the stare feed) |
| Was it for me | existing `robotAddressedJudge`, one new input: `overheard` and the seconds between speech and look |
| Age, quiet hours, media, may-address | existing gates in `attentiveListening` and the turn; the clip never bypasses them |
| Wire | one additive field on the duplex turn start, `overheard: {started_ms_ago, ended_ms_ago}`; old robots and old Homes ignore it |
| Settings | `robot.overheard.on` (on by default, rule D1), `robot.overheard.window_s` (default 4), device scope |

## Safety and privacy

Sound stays in the robot's memory and leaves the home never; it leaves the robot only when a look selects it, and then goes to the household's own Home like any wake. Age and surface gates outrank this (RULES): the same gates a normal wake faces run on the clip's speaker. A child's overheard speech is answered only when the child is recognized and facing the robot.

## Tests that must fail first

Chooser: speech ended 3 s before look is taken, 6 s before is not; speech from another bearing is not; media direction is not; quiet hours is not. Judge: a weather question is answered, "I told him I'd call" is dropped, a murmured fragment asks. Ring: cleared on sleep. Live: say a question to the room, look at the robot within 4 s, get one answer, no repeat of the question needed.

## Open choices, decided for now (owner can change)

Window 4 s after speech and up to 10 s of clip; ask-if-unsure before guessing; no on-robot transcription (Home transcribes, as for any turn).
