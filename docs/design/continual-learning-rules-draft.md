# Continual learning: rule changes for the architect and the owner (2026-12-25)

Decision record, proposed. Build state: phases 0, 1, 2 and 4 are in Home behind `learning.enabled` (default off); nothing here is live. The code in `backend/src/lib/learning/` obeys these drafts as written, and stays off until the owner approves rules 2 and 4.

Source: the continual-learning design (D1 to D7, section 9 of that note). Only Home rules are drafted here. The architect verdict is pending; the owner's approval of each `RULES.md` edit is pending. Each edit lands with `Owner-approved: <date>` only after that.

## Drafts, in the order the design lists them

1. **People design, section 5, "No inferred facts" (D4).** Replace with: an inferred fact is allowed, starts as a guess, is never said as a statement until promoted, and some kinds are never inferred.
2. **I2 (widen for one record).** An evidence entry from an observation (words and numbers, never a frame, audio, transcript or screen text) may be stored on a fact record. A `seen_once` guess is stored encrypted and deleted 30 days after it was first kept unless a second evidence group arrives. Owner answer 2026-12-24: seen_once on disk, encrypted, 30 days. Implemented: `evidenceWriter.ts` seals a `seen_once` row (`enc1:`) as status `archived`, so no recall path can read it.
3. **I1 and I5 (background lookup).** A lookup about a thing or a published work, in words that name no person, counts as "working out what is playing", at most 6 a day, on by default, an admin can turn it off. Not built in phases 0 to 4.
4. **New rule: never inferred, and never stated as a guess.** Health, mood as a trait, religion, politics, sexuality, ethnicity, money, pregnancy and an exact age are stored only when the person says them, then as sensitive. An unconfirmed guess is never said as a statement. Implemented: `promotion.ts` `NEVER_INFERRED`, `mayInfer`.
5. **I15 (urgent kinds).** Add a child handling something dangerous and a smoke or carbon monoxide alarm to what named people may be told, and allow the evidence record of an `immediate` event in the admin log. Phase 3, not built here.
6. **I17 and the shared limits on I9 to I17.** The fixed `immediate` kinds pass quiet hours and run on a robot assigned to a minor or guest; three kinds cannot be turned off; the list changes only by an owner rule change. Phase 3, not built here.
7. **`docs/NOTIFICATIONS.md`.** Urgent kinds as examples of `immediate`; a level is set by the catalog, never by a model. Phase 3.
8. **`docs/THIRD-PARTY-SERVICES.md`.** Name curiosity lookups as a budgeted background class. Phase 5.
9. **`docs/PRIVACY.md` and the Home privacy page.** A row for curiosity lookups, shown while they are on. Phase 5.
10. **Commons capability registry.** Add `curiosity_look` and `urgent_cues`. Phase 3, in commons `bot-host`.

## What the built phases rely on

- Rule 2 for the encrypted `seen_once` row. Until it is approved the flag stays off.
- Rule 4 for the never-inferred list. The code refuses an inferred kind on the list and any name that is not told.
- Existing: I9 to I13 (a child or guest is told-only; no observation writes about them), I22 (likes guesses, which stay in `inferred_likes`; this loop does not touch them).

## Open items for the architect

- Whether a learned fact on `memory_records` with status `archived` and `fact_type` set is acceptable as the sealed form, or the guess should move to its own table like `inferred_likes`. The row form keeps one definition (design D1) and no second fact shape.
- Migration 0298 adds six nullable columns; the discretion-build session's 0296 is not on `main`, so whoever lands second renumbers.

## Phase 5 build state (2026-12-25)

Built behind `learning.curiosity` (default off, needs `learning.enabled`) in `backend/src/lib/learning/activity.ts` and `curiosity.ts`. It relies on draft 3 (the background lookup, I1 and I5) and draft 2. Both are unapproved, so the flag stays off.

- Lookups use the title and the words "video game" only, built by `perception/outboundWords`. They are refused when the query names a household member, when the screen was not classified media, and for any child. The day's budget (6) is kept in a file in the records directory, not in memory.
- `learning.lookups` defaults on, as the owner decided, and matters only while `learning.curiosity` is on.
- Drafts 8 and 9 (`docs/THIRD-PARTY-SERVICES.md` and `docs/PRIVACY.md` rows) live in the org `.github` repository. Not edited from here; parked in the away log.
- Not built: the HTTP edge that lets a bot post observations, the `curiosity_look` capability in commons `bot-host`, and the Reachy seam. The look request is a plain bot-neutral shape (`LookRequest`), so any sensor can serve it.

## Phase 6 and 7 build state (2026-12-26)

Built behind `learning.consolidation.enabled` and `learning.kinds.enabled` (both default off, both need `learning.enabled`) in `backend/src/lib/learning/`; details in `docs/dev/learning-consolidation.md`. No `RULES.md` change was needed.

- **Decision (owner, 2026-12-26): the `device_brand` confirmation floor is 0.8, not 0.9.** Two independent logo reads reach at most 0.82, so 0.9 would make the type unreachable by observation.
- **Decision (owner, 2026-12-26): hobby and taste keep the 0.9 floor and stay `candidate` under observation alone.** Three observed sessions give a hobby 0.88 and three uses give a taste 0.82. Only the person's own word confirms them. No weights were changed. A test holds this (`kinds.test.ts`, "three observed sessions leave a hobby at candidate").
- The fitting report over synthetic personas shows 0 false positives; the misses come from the floors above and from fixtures short of evidence by design.
