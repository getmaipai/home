---
title: "Trace a robot turn"
type: how-to
audience: developer
---
Turn on the robot turn trace to see where a turn stopped: heard, decided, answered, sent or played. It is off by default, keeps the words for adults only, and needs no restart.

## Turn it on

As an owner or admin, set `diagnostics.turn_trace` (**Record robot turns for troubleshooting**, in the advanced AI settings) to on. The next thing the robot hears is recorded. Turning it off deletes the record at once.

## Read the timeline

On the hub computer, from an admin account, with no root needed:

```bash
cat /usr/local/maipai-home/diagnostics/robot-turns.txt
```

`robot-turns.json` beside it holds the same turns as `TurnTrace` records from `@maipai/spec`. An admin can also read `GET /api/admin/robot-turns`, which never includes words.

Each turn lists its stages with the time since the first one, then where it stopped. A reason in brackets is the gate's own word for its decision. The last 100 turns from the past 24 hours are kept.

Each turn also gets one line of speech timings, worked out from the stages (nothing new is stored): `Speech to words` is the time from the speaking stopping to the final words, and `first answer words to first sound` is the time from the model's first words to the voice's first sound. A stage that never happened shows `n/a`. `GET /api/admin/robot-turns` returns the same two numbers per turn in `timings` (`stt_ms`, `tts_first_audio_ms`, null when unknown).

## What the robot adds

While the switch is on, Home sends the robot `{"type":"trace","on":true,"id":"tr-..."}` over the voice socket. The robot answers with `{"type":"trace","id":"tr-...","stage":"robot_received"}` and may report `robot_play_started`, `robot_play_finished` and `robot_action`. Home also reads play progress from the `played` messages every robot already sends, so a robot without this support still shows when playing started and finished. While the switch is off, Home sends nothing and records nothing.

## Words

For an adult's robot, each turn also shows `Heard:` and `Said back:`. No words are kept when the robot's person or controls are child or teen, or after Home recognizes a child's or teen's voice in the call. Home only recognizes a child it met at home with learning on; any other child talking to an adult's robot is recorded. So is a line Home judged not meant for the robot, such as a television. A line whose speaker check fails keeps no words.

Home tells the robot whether it may write lines down (`"words": true` in the trace message); the robot keeps the last 100 in `/tmp/maipai-turns.log`. Names and person ids are never recorded. The rule is the 6a exception in [the design rules](../design/RULES.md).
