---
title: "Speak-first governor"
type: explanation
audience: developer
---

One module decides when a robot speaks without being asked. A source proposes an item, `decide` answers say, wait, screen, offer, gesture or drop, and a stored ledger makes sure the same item is never said twice. Code decides whether to speak. The companion model only writes the words.

## Where the code is

- `backend/src/lib/proactive/governor.ts`: the tier table and the ordered checks. Pure, no I/O.
- `followups.ts`: when a second telling is allowed, and the caps.
- `phrasing.ts`: opening intents, the last-8 opener memory, the fixed tier 1 bank.
- `ledger.ts`: the `proactive_items` table. One row per telling the robot confirmed.
- `inputs.ts`: reads presence, attention, calls, media, quiet hours, dials and the hourly budget from where they already live.
- `propose.ts`: the one door. It sends live only (never replayed) and writes the ledger from the robot's ack.

## Tiers

| Tier | Examples | Skips |
|---|---|---|
| 1 Safety | extreme weather, alarms | quiet hours, calls, empty room, dials; wakes the robot; every robot |
| 2 Time-bound | severe weather, a timer you set | the hourly cap for things you set; waits for a person |
| 3 Useful now | low battery, a reply arrived | nothing; 10 minutes apart, hourly cap |
| 4 Ambient | morning note | asks first as an offer |
| 5 Social | greeting | gesture first, never queued |

A source cannot raise its own tier. `SOURCE_TIERS` is the one table.

## Never repeat

The fingerprint is the event, not the message id. A new id, an edited headline or a restart changes nothing. Only a change in `stateKey` (severity, end-time bucket, phase) earns an update. Said means said: a row is written only when the robot answers `said`; `refused:asleep` leaves the item waiting. "Someone was in view" is stored as a yes or no, never who (rule R1). Rows are kept 7 days.

## Settings

- `unprompted.dial` (person), `person.robot.may_address`, quiet hours and `robot.initiative.max_offers_per_hour` already exist and are reused.
- `robot.proactive.speak` and `robot.proactive.wake_to_speak` (robot) are new. Unset reads as `safety_and_timely`, or `safety_only` on a minor's robot (rule D1).
- Settings, Robots, a robot, shows "What it told you today" with one button per item that ends it until it gets worse.

## What the robot repos must add

Home sends today with the current spec, so nothing breaks before they ship.

1. Wake cue: treat `notify_gesture` with gesture `perk` as wake, lift the head and look for a face when asleep. Home sends it 2.5 seconds before a spoken `announce` for tiers 1 and 2.
2. Ack result: put `result` (`said`, or `refused:<reason>` such as `refused:asleep`) and `heard_by_someone` (a face was in view while it spoke) in the `ack` frame for `announce`. Without them Home treats a plain ack as said and uses its own presence guess.
3. Tier 1 `announce` with `urgent: true` speaks asleep with no face, after the wake cue.
4. Spec, later: additive `announce.wake` and `announce.look_at` so the cue and the line are one command.

## Not built yet

Rule N1 says a notice is companion-written, held for quiet hours and never both spoken and shown. The safety tier follows today's behavior instead (a fixed reviewed line, through quiet hours, also shown). It needs one owner-approved sentence in `RULES.md`.

## One door

Greetings, spoken notices (`noticeReadAloud`), robot notices such as the battery (`robotNoticeQueue`) and weather all call `propose`. `tests/proactive/oneDoor.test.ts` fails when any other file sends `announce`, `offer` or `notify` directly. Offers (they answer speech the robot just heard, with their own gates) and the silent `notify` card are the two listed exceptions. A greeting is tier 3: the household turned spoken greetings on, so it speaks when someone is there, under the hourly cap and spacing.
