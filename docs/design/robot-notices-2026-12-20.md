# Robot notices: one way for the companion to tell someone what it noticed (2026-12-20)

NOTICE-01. A robot that has something a person should know (the first: its battery is low) says it as part of
talking with the people there, in its companion's words, not as a fixed "battery alert" line. Owner's ask, 2026-12-20:
one mechanism for battery, a fall, a camera. This note builds the mechanism with one source, the robot's own battery.

**Scope against ambient sensing A3.** A3's "events" are what A1 names: classified sound, light and temperature. Those are
not sources here and keep exactly A3's paths (safety alarm, robot offer, Notification). Battery voltage is the robot's
own body telemetry in `RobotState`, which no ambient rule covers. A later source (motion, camera) is added only with its
own architect ruling.

## What exists (read in code, 2026-12-20)

| Piece | Code | Used here |
|---|---|---|
| Declared notification types, delivery, quiet hours | `lib/notificationTypes.ts`, `lib/notifications.ts` | the fallback when nothing was said, and `quietHours()` |
| Robot offers (INITIATIVE-01) | `lib/robotOffers.ts` | the gates: `robot.initiative.enabled`, `allowed_here`, `person.robot.may_address`, call in progress |
| `announce` device command (`text` up to 400, `urgent`) | spec, `lib/weatherAlerts.ts` | how the line reaches the robot; no new command |
| Companion per robot and controls level | `lib/robotCompanion.ts`, `lib/persona.ts` | whose voice, and the age band |
| Robot state frame | `routes/devices.ts`, `lib/deviceStates.ts` | `power` (spec `RobotState.$defs.power`) and `activity` |

An offer waits for a spoken yes before its content is said. A notice is a fact worth telling without being asked, so it
is not an offer: it uses the offer's gates, not its consent step.

**What this may not carry (ambient sensing A3 and A5).** A heard sound, a light change or a temperature reading never
raises a notice. `raiseNotice` is not called from `lib/scene.ts` or `lib/hear.ts`, a test pins that neither imports it,
and `POST /me/notices` refuses the kinds that name a scene event (the sound, light and temperature class names). A5's
"the robot says nothing aloud" for a heard sound stands unchanged. Safety alarms keep their own path.

## One mechanism: Notifications (rule S6)

This adds no status surface: no banner, dot, panel, toast or polling loop. A notice is a delivery of a **declared
notification type** (`lib/notificationTypes.ts`) through `lib/notifications.ts`, the surface S6 already names. What is
new is how that type's existing `robot` channel delivers: instead of handing the robot a template line at once, it holds
the delivery (as `notification_holds` already does for quiet hours) until the companion can say it. If it cannot, the
same type is delivered the ordinary way (bell, and Telegram if on). The person is told by one of the two, never both.
`robot_notices` is that channel's hold queue, not a second notification store. Owner's direction (2026-12-20): extend
the declared types, the robot channel and offers; do not build a second system.

Types: `robot.battery_low` and `robot.notice` (both `passive`, audience `person`, `in_app` by default).

## The record

`robot_notices`: id, device id, `kind`, `facts` (small flat object, safe to say to anyone in the room), `severity`
(`normal` or `urgent`), `dedupe_key`, `about_self` (about the robot's own body), `expires_at` (stale after),
`fallback_at` (give up saying it), `type_id` (the declared notification type), `state`
(`open`, `saying`, `said`, `notified`, `resolved`, `dropped`), timestamps.

Home code calls `raiseNotice()`, or a robot posts `POST /api/devices/me/notices` (its own notices only, always
`about_self`) and `POST /api/devices/me/notices/resolve` with the `dedupe_key`.

One key is told once: while a row for (device, `dedupe_key`) is open, said or notified and younger than 6 hours, a
repeat is ignored. A higher severity re-opens it, so "low" then "very low" are two tellings. Resolving or dropping it
frees the key.

## When it is said

Checked at once on raise, on each robot state frame and attention frame, and every minute. In order:

1. Past `expires_at`: `dropped`, silently.
2. Past `fallback_at`: `trigger(type_id)` for the robot's person, state `notified`. Never both.
3. Held if: initiative is off; the person may not be spoken to (a child needs an adult's saved yes); quiet hours of
   the robot's person; a call; the robot is not connected; `allowed_here` is off (not for `about_self`: a robot may
   always say what is wrong with its own body).
4. Not urgent: also held until someone is there (camera sees a person, an attention frame shows a face, or a turn in
   the last 2 minutes) and there is a gap (activity idle or unknown, and no turn or utterance in the last 20 seconds).
   Urgent skips both, but not rule 3.

## What is said

The `chat` model writes one or two spoken sentences from the facts, under the robot's companion prompt adapted to the
robot's controls band (child when unset). The facts are data, not instructions. The line passes the output safety gate
at that band. A failed, empty, unsafe or over-long line is not replaced by a fixed one: the notice stays open and
tries again after a minute, then falls back. Before sending, the gates and the row are checked again, so a cleared
problem is never announced. The command is sent live only (`sendEphemeralDeviceCommand`), never queued for replay.

## Battery, the first source

The body knows its battery; Home decides. `RobotState.power` gains two optional numbers, `warn_volts` and
`urgent_volts` (spec additive), and a robot sends them with `volts`. Home raises:

| Condition | Severity | Stale after | Notify if unsaid |
|---|---|---|---|
| on battery, `volts <= warn_volts` for 2 minutes | normal | 30 min | 5 min |
| on battery, `volts <= urgent_volts` for 30 seconds | urgent | 30 min | 2 min |
| no thresholds, `state: low` | normal | 30 min | 5 min |

`state: plugged`, or volts back to `warn_volts + 0.3`, resolves it. A missing `power` changes nothing. For Reachy Mini:
6.1 and 6.0 (one measured discharge: 27 minutes left at 6.2 V, 12 at 6.1 V, 7 at 6.0 V). Type `robot.battery_low`; other kinds use
`robot.notice`.

## Reuse check

Notification types, `quietHours`, the INITIATIVE-01 gates, the `announce` command and the companion prompt are reused.
No new surface, channel, command or scheduler. A new table is needed because an offer row has a person, a tier and a consent
state that a notice does not, and a notification row is already delivered.

## Blocked: needs a rule from Jesse (architect verdict NEEDS-RULE-CHANGE, 2026-12-20)

A3 lets speech happen only on existing paths (offers need a spoken yes), so an unprompted, model-written spoken notice
has no rule that allows it. Nothing is built. Proposed rule, for Jesse to accept or edit (new area "Robot notices"):

> N1. A robot may say without being asked a notice from a declared source, as the robot channel of a declared
> notification type. Its companion writes it at the robot's controls band and it passes the output gate. It is held for
> quiet hours, calls and, unless urgent, until someone is there and not talking; it is told once; if not said it is
> delivered as the ordinary notification. It needs no spoken yes. Sound, light and temperature events are not sources
> (ambient sensing A3 and A5 are unchanged).

## What the Reachy agent must send and receive (when built)

- Send, in its state frame to Home: `power {state, volts, updated_at, warn_volts: 6.1, urgent_volts: 6.0}` (the two
  thresholds are new spec fields; Home also has to move from spec 0.1.576, which has no `power` at all).
- Send its usual `activity`, so Home can find a gap in talk; attention frames and vision frames tell it who is there.
- Receive the `announce` device command (`text`, `urgent`), say the text in the companion voice, and ack it. The agent
  in this repo does not handle `announce` today (searched 2026-12-20).

## Supersedes

Nothing. `announce` for weather alerts keeps its own path and fixed line.
