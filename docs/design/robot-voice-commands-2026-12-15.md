# Robot voice commands: what the robot needs to do

Page type: design note. Summary: Home now turns exact spoken requests into `{"type":"command"}` messages on the duplex socket and speaks one confirmation line. The robot (reachy-mini `spark/home_client.py`, `_listen`) must act on four new command names. This note is the whole brief for that separate task.

## Decision

Detection, wording, the volume setting and the confirmation line live in Home (`backend/src/lib/robotCommands.ts`, wired in `duplexSession.ts` and `duplexDeps.ts`). The robot only performs. The messages are additive: an old robot ignores names it does not know, which `_listen` already does. These are Home wire messages, not spec records, so no commons change is needed.

## Command ids (Home registry `ROBOT_COMMAND_IDS`)

`volume_up`, `volume_down`, `volume_set`, `turn_around`, `look_at_me`, `look_left`, `look_right`, `look_up`, `look_down`, `hold_still`, `face_front`, `be_quiet`. Sleep keeps its own message.

## Messages the robot receives

| `name` | Fields | What the robot does |
|---|---|---|
| `volume` | `command_id`, `level` (20 to 100, multiple of 5) | Set the speaker to `level` now through the daemon's volume call and store it as the owner level, so the day and night logic and `hold_volume` keep it. Mark `VOICE_VOLUME` so a running hold ends. |
| `turn` | `command_id`, `yaw_deg` (180), `max_deg_per_s` (30) | Turn the body by `yaw_deg` relative to now. Never faster than `max_deg_per_s`. |
| `look_direction` | `command_id`, `direction`, `yaw_deg`, `pitch_deg`, `max_deg_per_s` | Move the head by the offsets, relative to the current pose. `yaw_deg` positive is the robot's left; `pitch_deg` negative is up. Cap speed at `max_deg_per_s`. Hold the look for about 10 s, then return to idle behavior. |
| `face_front` | `command_id`, `max_deg_per_s` | Return body and head to the front pose at no more than `max_deg_per_s`. |
| `hold_still` | `command_id`, `seconds` (120) | Stop idle motion, tracking and turn-to-speaker for `seconds`, or until the next movement command or sleep. |
| `look_at_speaker` | `command_id` (new, optional) | Unchanged: existing behavior. |

Rules: the cap is 30 degrees a second for every move above, and the robot clamps again on its side. `motor_guard.py` limits still apply. Home sends the confirmation audio on the normal reply path, so the robot plays it like any reply.

## Demo mode (2026-12-16)

"Demo mode on" and "demo mode off" (and "turn on demo mode", "start demo mode", "stop demo mode", "exit demo mode") are Home-only requests in `backend/src/lib/robotDemoMode.ts`. So are the plain ways of saying it (owner, 2026-12-16): "start always listening", "keep listening", "listen all the time"; and "stop always listening", "stop listening", "only answer when I say your name". The whole remark must be the request. The robot gets no message; it hears one confirmation line. "Stop listening" is not a sleep request or `be_quiet`.

- Demo mode is a flag in memory for one robot. While it is set, the addressed gate reports itself off. The saved `robot.answer_when_addressed` value is never written, so a hub restart also ends it.
- It ends on "demo mode off", on a spoken sleep request, and on a check-in whose `activity` is `asleep`.
- Only an adult's robot set to adult controls may turn it on. Anyone may turn it off.
- An exact demo request passes the addressed decision with no name said, so it works with the gate on. The TV drop and the safety pass still run before it.

## Done for the robot task

1. `_listen` handles the five new names; unknown names stay ignored.
2. A test per name (fake body) and a wake test on the robot: say each phrase, see the move, check the speed.
3. `docs/user/spark/` lists the phrases; `design-lessons.md` records the 30 degrees a second cap and the volume interplay.
4. `scripts/robot-drift.sh` prints "robot matches the repo".

## Known limits

- With the addressed gate off every line the robot hears is answered, so a TV line that is exactly "turn around" would act. With the gate on, only name-addressed lines and follow-ups reach this layer.
- The words are English only. `hold_still` has no "resume" phrase; "face front" or the next move ends it.
- Volume steps start from the stored `robot.volume`. A change made on the robot's own buttons is not seen until the setting syncs.
