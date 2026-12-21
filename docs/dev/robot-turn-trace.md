---
title: "Trace a robot turn"
type: how-to
audience: developer
---
Turn on the robot turn trace to see where a turn stopped: heard, decided, answered, sent or played. It is off by default, keeps no words or names, and needs no restart.

## Turn it on

As an owner or admin, set `diagnostics.turn_trace` (**Record robot turns for troubleshooting**, in the advanced AI settings) to on. The next thing the robot hears is recorded. Turning it off deletes the record at once.

## Read the timeline

On the hub computer, with no root needed:

```bash
cat /usr/local/maipai-home/diagnostics/robot-turns.txt
```

`robot-turns.json` beside it holds the same turns as `TurnTrace` records from `@maipai/spec`. An admin can also read `GET /api/admin/robot-turns`.

Each turn lists its stages with the time since the first one, then where it stopped. A reason in brackets is the gate's own word for its decision. The last 100 turns from the past 24 hours are kept.

## What the robot adds

While the switch is on, Home sends the robot `{"type":"trace","on":true,"id":"tr-..."}` over the voice socket. The robot answers with `{"type":"trace","id":"tr-...","stage":"robot_received"}` and may report `robot_play_started`, `robot_play_finished` and `robot_action`. Home also reads play progress from the `played` messages every robot already sends, so a robot without this support still shows when playing started and finished. While the switch is off, Home sends nothing and records nothing.

## What it does not record

Words heard or said are left out, because design rule 6a forbids them in any trace. Lengths are recorded instead.
