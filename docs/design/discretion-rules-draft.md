---
title: "Draft rule changes for the discretion feature"
type: reference
audience: developer
---
# Draft rule changes for the discretion feature

Applied to `docs/design/RULES.md` on 2026-12-24 (owner approved in chat). Draft text for `docs/design/RULES.md`, "Perception and identification". Source: the discretion design (reachy-mini repo, `docs/design/reachy-experience/discretion-design.md`, section 9). Nothing here is in `RULES.md` yet. Only the owner changes a rule; a landing commit carries `Owner-approved: <date>`. Until then the feature is built behind `discretion.enabled`, which defaults off, and I2, I3 and I6 stay as written.

## Supersedes

I2 (private-screen clause), I3, I6, and the "an admin can see and forget" wording in I4, I12, I13, I20 and the logo and thing memory of I2.

## Proposed text

I2. (change) What is taken in is dropped, with one addition: a one-sentence gist of what was witnessed, a private screen included, may be kept on the hub, encrypted like a print, as a person-scope record that only its owner can read, labeled as a discretion item or as ordinary, fading 30 days after it was last seen. Never kept: a frame, a crop, a transcript, the exact text of mail, messages or documents, passwords, codes, card and account numbers, and sexual content involving a minor (`docs/SAFETY.md` governs that).

I3. (change) Screens may be read, and what a person is doing on a screen may be understood and kept as in I2. Place records keep nothing shown on a screen.

I6. (change) Ratings and gates apply. No discretion item is said aloud, to anyone, in any room, its owner alone included.

I5. (restated, unchanged) Nothing from a private screen leaves the home and no lookup is made about it.

I4, I12, I13, I20 and I2's logo and thing memory. (change) "An admin can see and forget" becomes "an admin can count and forget" for a person's items. I12 and I17: recognition unlocks nothing, including private speech; "nothing private with others present" becomes "nothing private aloud".

New section "Discretion":

D1. The never-kept list is fixed and checked at write time.
D2. A shipped topic list is the floor: a hit makes an item a discretion item in code. A miss is not safe; anything witnessed, overheard or inferred goes to the judge.
D3. A local judge, separate from the talking model, served by the household's own engine, answers only "discretion or not". It can add discretion, never remove a list hit or a person's mark. Under 0.7 confidence, past its budget or unavailable, the item is held. On a hub too slow to run it, everything witnessed, overheard or inferred is held.
D4. One function in Home decides what may be said, for every channel. A discretion item never reaches the talking model.
D5. The robot may decline and may never deny, invent or mislead. Declines use two fixed lines.
D6. Nobody reads another person's items, an admin or a parent included. An admin sees a count and can delete.
D7. Self-harm and injury alerts use the existing urgent tier and state the kind and who, never the content.
D8. Witnessed, overheard and inferred discretion items fade 30 days after last seen; the owner can keep or forget.

## Architect verdict

ARCHITECT VERDICT: NEEDS-RULE-CHANGE

Item DISCRETION-01, 2026-12-24. Cites I2, I3, I4, I6, I12, I13, I20 and the logo and thing memory clause: each says an admin can "see" or says private screen content is dropped, which the design changes. Needs the owner; only Jesse changes a rule. Until then the feature stays behind `discretion.enabled` (default off).
