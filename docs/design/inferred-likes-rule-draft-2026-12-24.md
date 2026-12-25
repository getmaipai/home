---
title: "Rule I22: inferred likes (owner-approved 2026-12-24)"
type: reference
audience: developer
---
# Rule I22: inferred likes

Jesse approved this rule in chat on 2026-12-24. It lets the robot keep a guess that a named adult likes something it saw them wear, hold or watch, as an `inferred` preference, and bars it from ever being said as fact. It follows the owner answers in the continual-learning design. The store, the gates, the once-a-day question and the 30 day expiry are built (`backend/src/lib/perception/inferredLikes.ts`); the step that reads a character off a picture is not.

## What the rules say today

- I17: the robot may make a short social remark about what it sees, never about a body, age, health, mood or dress state.
- I2: what is taken in (frames, audio, transcripts) is dropped, except face, logo and thing memory.
- I8: an upload teaches Home nothing new unless the person says so.
- The people-and-sources design says "No inferred facts". The continual-learning design (decision D4) replaces that for taste, with a never-inferred list.

## Proposed text for RULES.md, under Perception and identification

**I22. A guess about what a named adult likes may be kept, hedged, until it is confirmed or 30 days pass.** Home may keep "may like X" as an `inferred` preference (the spec `MemoryRecord` kind `preference`) when it saw X in published media, or worn or held by a named adult, with the evidence as words, the day, and a confidence below 0.8. It is stored encrypted on disk, visible to and erasable by that person and an admin, and deleted 30 days after it was first kept unless the person confirms it. It is never said as fact: the robot says "you might like" or asks. What was worn is never kept, only the thing liked: the record says SpongeBob, not pajamas. Off until an admin turns it on; quiet hours hold it. Seen only in published media, worn or held things, never a private screen or an upload (I2, I3, I8); an unsure age counts as a child. It may ask one confirming question per person per day, through I17's gates, only when that person is alone with the robot, never about body, age, health, mood or dress state; a yes makes it a stated fact, a no deletes it. Never kept for a guest, and never any taste for a child (a child's robot keeps only what the child says). "Forget me" and "forget that" delete it. This widens I2 for this record only.

## What this changes

| Where | Change |
|---|---|
| `docs/design/RULES.md` | The paragraph above becomes I22 after I21, with `(Owner-approved 2026-12-24.)` |
| Spec | None. `MemoryRecord` kind `preference` holds it, with `fact_confidence` and evidence |
| Home | A step after the person-attributes guess that turns one logo, character or hobby object near a named adult into an inferred preference, behind a household switch that is off until an admin turns it on |
| Robot | Nothing. The robot sends pictures and plays the question |

## Reuse check

No new component. It reuses `MemoryRecord` and `remember()` for storage, the I21 ledger shape (30 days, encrypted, erasable by the person) for retention, and the existing naming and speaking-frame paths for who is in view. A prebuilt memory product would break the local-only promise.

## Supersedes

Nothing in RULES.md. It replaces the "No inferred facts" bullet in people-and-sources-design.md for taste only, as the continual-learning design D4 already records.

## Questions the owner answered

1. Ask once, then keep a yes: yes, one question per person per day, only when alone with the robot.
2. A guest: nothing is kept.
3. A child: told facts only; no hobby or taste is inferred.

Status: owner-approved 2026-12-24 in chat; architect APPROVED 2026-12-24 (second pass); now rule I22 in RULES.md. Not built: the vision step that turns a seen character into a call to `noteSeenLike`, which needs a model proven on real pictures.
