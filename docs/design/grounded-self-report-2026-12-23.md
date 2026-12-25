# Grounded self-report

Status: built 2026-12-23 (SELF-01). Page type: design note.

**Summary.** A companion says only what its turn context says about itself. Every claim about its state, place, body, activity, senses, memory or feelings comes from a typed self fact with a source and an age, or is said honestly with no invented detail. A character backstory is allowed only as marked play, never as present fact about the room.

## The problem

A companion asked "what are you doing?" answered "just sitting on the couch" while the robot was nowhere near a couch. Nothing in the turn told it where it was, so the model filled the gap with a plausible scene.

## Where self-report came from before

- Persona prompt (`buildStablePrefix`): voice and character, no facts about the body.
- Robot turns (`nodes/context.ts`): `robot-health` (battery, temperatures, parts), `robot-scene` (last description with its age, `lib/robotVision.ts`), `robot-room` (confirmed room name), `robot-history`, `heard-song`. These were scattered lines with no rule on how to use them for "what are you doing" and nothing for chat surfaces, which carry no body facts at all.
- No post-check on the reply.

## What was built

1. **Self facts** (`lib/selfFacts.ts`, `lib/selfFactsTurn.ts`). Shape `SelfFact { key, value, source, ageSeconds }`. Keys: body, docked, posture, activity, battery, room, scene, heard, time, asked, recent_action, memory. One `self-facts` context item per turn (not bare, not ephemeral). A robot turn fills docked, posture, activity, battery from robot state, the scene from the last real picture with its age, and the room only when confirmed. A chat turn gets the clock and the line "You have no body in this conversation".
2. **Prompt fragment** (`SELF_REPORT_RULES`, appended in `messages.ts` outside the data wrapper): say only what the facts say; never invent a place, furniture, object, activity, earlier action or remembered event; the limit covers only those, so the companion keeps its character (tastes, moods, opinions, playful wondering); when it truly does not know it says so in its own words and turns the talk back, and the rule quotes no example sentence (2026-12-25: a quoted "I'm just here with you" was repeated for every question about itself in the robot-path bench, 8 to 18 times in 116 replies); backstory only as marked play.
3. **Reply check** (`checkSelfClaims`, run after the output gate): list-based, no model call. A first-person sentence without negation or a play frame is flagged when it names a place, furniture, activity, past event, or an event behind a feeling ("I was thinking about you") that the self facts do not contain. Codes: `place_unsourced`, `furniture_unsourced`, `activity_unsourced`, `past_event_unsourced`, `feeling_event_unsourced`. The log line carries surface, sentence count and codes only, never words (rule 6a). It logs; it does not rewrite or block.

## Decisions

- Log-only first. A flagged reply is not rewritten because a false positive that edits a child's reply is worse than a counted miss. The counts decide whether to promote it to a rewrite.
- List-based, not model-judged: free, fast, runs on every reply. A model judge can replace the list if misses show up in the logs.
- Home owns the shape for now. It moves to `commons/spec` when a second repo (bot, robot firmware) needs to build the block itself.
- A mentioned scene term counts as sourced: "I can see you at the table" passes when the picture says table.

## What robots must report

Reachy Mini and StackChan send in the robot state frame or pulse: `docked` (boolean), `posture`, `activity` (asleep or awake band), `battery_level`, and the scene caption through the look path. Not yet reported anywhere, so absent: an own-action log (what the body did in the last minutes). When a body sends one, it goes to `selfFactsForTurn({ recentActions })` and the companion may mention exactly those actions.

## Eval table

Twenty rows in `backend/src/lib/selfFacts.test.ts`: ten fabrications that must flag (couch, kitchen, sleeping while awake, TV not in scene, thinking about you, a walk, a remembered event that never happened, yesterday at the park, garden in chat, reading at a desk) and ten honest or sourced replies that must pass (just here with you, no body in chat, cannot see, table in the scene, docked and awake, lamp in the scene, play frame, plain feeling, "I don't remember", a logged action).

## Not covered

Past events phrased without a first-person verb from the lists, and spoken-only surfaces where the reply is paraphrased after the check. Live model behavior against the new fragment is not measured here.
