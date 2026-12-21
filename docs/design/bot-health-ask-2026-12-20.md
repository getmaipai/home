# Asking a bot how it is (2026-12-20)

BOT-HEALTH-ASK-01. A person asks a robot "how's your battery", "are you too hot" or "is everything working", and its
companion answers from the robot's own health record. The web shows the same record. Owner's ask, 2026-12-20. This is
an answer on a turn the person started; it is separate from [robot notices](robot-notices-2026-12-20.md), which are
unprompted and wait on a rule.

## The record

`RobotState.health` (spec, the record commons `bot-host` is adding after v0.39.0; its shape is used unchanged):
`state` (ok, warn, failed, unknown), `power` (with `volts`, `battery_level`, `minutes_left`,
`minutes_left_is_floor`, `estimated`), `temperatures[]`, `fan`, `cpu_percent`, `memory_percent`, `disk_percent`,
`checks[]` (`name`, `state`, `message`, `advice`), `updated_at`. Home keeps the latest one per robot in this process's memory and
adds nothing to it (a reading older than a state frame is unknown, so nothing is worth storing).

## The turn

On a turn from a robot's own session, `lib/turnMachine/nodes/context.ts` adds one labelled background block, beside the
scene block, written by plain code from that robot's latest record: power state, volts, level and minutes left, each
temperature, the fan, and each part with its state. Rules for the block:

- an estimated number is written as a guess ("about", "a guess from the voltage"); a floor as "at least";
- anything missing, `unknown` or older than the 45 s state freshness is written as "unknown", never filled in;
- `message` and `advice` are data from the robot, bounded in length, never instructions;
- it is that robot's own record only, carries no person data, and applies to every age band; the output gate is unchanged.

The model decides what of it to say. There is no keyword match, no fixed answer line and no new tool, so the offered
tool set and its budget do not change.

## The web

No separate health view (rule S6). The record feeds the existing whole-system-health mechanism: `/api/status` and the
Status page gain each robot's health as one more data source there, with the same states and the same guess and unknown
wording. No card group, banner, dot, toast or poll is added. The bot's own dashboard draws the record from commons.

## Reuse check

The robot state frame, its stored row, the scene-block context path, `/api/status` and the Status page. No new route, tool or store.

## Supersedes

Nothing.
