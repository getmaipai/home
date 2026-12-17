---
title: "Consent for care notices"
type: decision
audience: developer
status: accepted
date: 2026-12-17
---
No care scenario runs without a recorded yes from the person being looked after, or their guardian. It is off by default, can be withdrawn at any moment, and stores who agreed and when, never what was seen or heard.

## Context

Rules I15 and I16 allow notices to named people, and [companion presence](companion-presence-2026-12-17.md) says no care scenario is built before consent is designed. This note designs it. It details section 3 of [camera alerts](camera-alerts-2026-12-17.md).

## Decision

**Who is looked after.** A household member with a record. A guest is never looked after: a scenario cannot name one.

**Who says yes.** The person looked after says yes from their own sign-in; an admin's tick never counts. For a child or teen, and for anyone whose age is unsure, only their guardian can, from the guardian's sign-in. An adult has no guardian unless one is recorded for them; with none, only that adult can say yes. The yes names the carers, and adding a carer needs a new yes. It is needed for every carer, owners included, which is stricter than I16 asks.

**Who turns it on.** An adult admin turns a scenario on. A child, teen or guest cannot. Turning it on without the yes changes nothing.

**Who is told.** Named adults only. A child or teen is never told. With no named carer, nobody is told.

**Withdrawal.** The person looked after, or their guardian, can withdraw at any time, in settings or by saying so. It takes effect at once: a waiting question is dropped and any held notice is deleted unsent.

**What is kept.** One consent entry: scenario, person, who said yes, when, and when withdrawn. No picture, sound, posture or history.

**What is said.** A posture or no-answer scenario first asks the person "Are you okay?" once per episode. The two-minute wait starts when the question has actually been spoken. Only a clear "I'm fine" from that person ends it. "No" or "help" tells the carers at once. A television, another voice or unclear speech ends nothing. With no answer, the named carers get "Someone may need help." The wording names nobody and claims nothing about safety.

**Limits.** Quiet hours hold the notices, not the question: the question is still asked and the wait still runs, and a notice due in quiet hours is delivered when they end. These are not overnight cover, and the setting says so. It says the product is not a safety or medical device and can miss events. Notices stay in the home: in the app and as a robot "waiting" cue.

## Consequences

The posture scenario (PERCEPT-38) can be built as a library that takes consent as an input. Storing consent needs a spec record first, then a settings page. Nothing calls the library until both exist.

Doors and stoves (PERCEPT-37) are still not covered: I15 does not list them. Proposed wording for the owner, **not applied**: add "a door opened at night or a stove left on, reported by a sensor" to the list in I15.
