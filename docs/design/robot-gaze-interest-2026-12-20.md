---
title: "Interest-driven gaze: a robot looks only at things worth looking at (design, 2026-12-20)"
type: reference
audience: developer
---
A robot may look only at something it has detected and finds interesting, for about as long as a person would, then tire of it and come back later. With nothing worth a look it rests calmly or scans slowly. Pure logic in commons `bot-host`, off by default; bodies only perform the cue.

Design note, never published. Status: built in commons `bot-host` (`presence/gaze_interest.py`, HUM-95); no body wiring yet. Builds on [attend and scan](robot-attend-and-scan-2026-12-15.md), [robot vision](robot-vision-2026-10-21.md), [companion presence](companion-presence-2026-12-17.md) and the shared look (HUM-82, HUM-85).

## 1. Why it stared at a corner

Found 2026-12-20 in the old Reachy kit and the shared host:

- `agent/gaze.py` (`about`) turns 10 to 24 degrees from the resting aim at random, with no object there; `face` looks back to where a face was up to 600 s ago, though nobody is there now. Both hold 1.5 to 3.5 s on a bare bearing.
- `bot-host` `GazeController` look-around sweeps 35 degrees after a lost face, and `IdlePolicy.sound_look` holds a sound bearing, both with nothing detected.
- `InterestScorer` ranks people, pets, screens, sounds and shared looks but has no static items, no dwell lengths and no boredom return, and nothing in the hosts calls it yet.

## 2. The rule

A gaze target must be an object the vision part detected and last saw recently (person, pet, moving thing 1.5 s; sound 4 s; screen, light, item 300 s, because they were detected once and remembered by place memory). Staleness ends the look at once. A bearing alone is never a target.

## 3. Candidates and first interest

| Candidate | Interest | Dwell |
|---|---|---|
| Person (strongest; moving adds) | 0.8 | 6 to 20 s; a person typing 8 to 20 s |
| Pet | 0.7 | 5 to 12 s |
| Shared look (HUM-82) | 0.9 | its 1.2 to 2.5 s lifetime |
| Moving thing | 0.55 | 2 to 5 s |
| Playing screen | 0.5 plus 0.4 times content interest | 8 s plus up to 120 s by content, so a good show holds a minute or two |
| Light | 0.3 | 1 to 2 s |
| Sound direction (only with something detected there) | 0.35 | 1.5 to 3 s |
| Family photo | 0.4 | 6 to 12 s |
| Painting | 0.25 | 3 to 5 s |
| Idle screen, nobody there | 0.2 | a 2 to 4 s glance |

Interest scales down with the age of the last detection. Nothing under 0.12 is worth turning for.

## 4. Human behavior

- **Dwell** is drawn once per look from the table.
- **Boredom and return.** When a look ends, that object drops to 10% and recovers over 3 s (person), 8 s (pet), 45 s (idle screen), 120 s (painting), so it comes back later but not at once. A held look's interest also fades toward 60% so a better object can take over after 2 s (the scorer's margin 0.1 and minimum look).
- **Glances return.** A look of 5 s or less (painting, light, idle screen) goes back to the person or pet it left, if that was within 20 s.
- **Typing person and screen.** A person at a screen is held 8 to 20 s, then the screen gets a 2 to 4 s glance (it recovers in 12 s beside a person, not 45), then back to the person.
- **Interrupts.** Anything that beats the current look by 0.1 after 2 s wins, so a pet walking in breaks a painting look. Addressing and speech direction stay with the scorer and arbitration above this.

## 5. Nothing to look at

`rest`: the calm idle pose (the calm-idle numbers: breathing, small drift, 1 to 2 s glances only to real things). `scan`: after 20 s of rest, one slow sweep of 8 s every 45 to 90 s; it never holds a bearing and any candidate cancels it. No fixed stare ever.

## 6. Where it sits

`GazeChooser.step(now, objects, busy)` returns `look` (target, bearing, seconds left), `rest`, `scan` or `off`. Hosts feed it the objects the Stack's Look reports (HUM-85's `labelSharedLook` and place memory bearings) and `note_shared_look` from `SharedLook`. Setting `robot.gaze_interest`, device scope, off by default; when off the body keeps its old behavior. Not changed: the old kit, `RULES.md`, rule I9 (natural attention) covers it.

## 7. Open

Body wiring in the Reachy and StackChan hosts (retire the random `about` look when the setting is on) needs a robot run (hardware). Dwells and recovery times are unmeasured starting values. A spec tag is needed before Home honors the setting.

## When someone looks at the robot (HUM-96)

With the setting on, the robot notices a face turned toward it and answers it once.
It reads head direction (the HUM-80 head pose of faces the watch already tracks),
not eye tracking: a person can face the robot while looking past it.

| Behavior | Rule |
|---|---|
| Counts as looking | head within 15 degrees sideways and 20 up or down, held 0.7 s; it stays counted up to 25 and 30 |
| Turn | that face outranks every other target |
| Acknowledgment | one nod or small tilt per look, at most one per 90 s; tilt only on a body with a head roll axis |
| Held back | while speaking, asleep, in quiet hours, running hot, held or fallen |
| Not a stare | after 4 to 8 s it glances aside for 1.5 s and returns |
| Several people | one is picked (largest face) and kept |

The numbers are unmeasured. It runs on the Reachy host with `MAIPAI_BOT_ATTENTION=1`.
On StackChan it runs in the host's own face follow: it aims at the facing person and nods
(no head roll, so no tilt), at the camera loop's pace of about two looks a second.
