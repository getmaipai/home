# Desktop control: threat review (2026-12-16)

Threat review for the first slice of letting the hub's helper see and act on a computer's desktop (parity row 77). It is a new slice beside
[coding on another computer](other-computers-threat-review-2026-12-16.md), with its own verdict, and rests on rule D1.

The verdict is given by the architect gate (item DESKTOP-01), which reads this note with rules 0, C3, C7 and D1.

## The slice
Everything starts and is answered at the computer, by command. The person turns desktop control on, lists apps by bundle id, then asks for one
window capture, one click or one line of typing. The hub only answers one question: may this computer's person use it now. No frame and no
action travels over the network.

## Threats and controls
| Threat | Control |
|---|---|
| D-1. A child, teen, guest or unknown caller uses it | The helper asks the hub with its own key before each step and again after the allow. Only an adult who may still hold a helper key gets yes. No override opens it in this slice. No answer is no. |
| D-2. The hub or a model drives the desktop | The channel has no desktop frame. The commands run only from this computer. |
| D-3. A script or the coding agent answers the allow | The allow is read from a terminal and refused without one. The agent's sandbox cannot read the helper's folder or keychain. |
| D-4. A private app is read | Nothing is listed by default. Capture and input name one listed app. Known terminals, System Settings and password apps cannot be listed. |
| D-5. The picture is kept or sent | It is held in memory, never written, logged or sent, and overwritten when the step ends. The hub receives nothing, so no hub image check is needed yet. |
| D-6. Typed text does more than the question says | Control and invisible characters are refused and the question quotes the whole text. |
| D-7. An action lands in the wrong place | The app must be in front, the point must be inside its window and its window must be on top there. |
| D-8. The person cannot stop it | The stop key and `stop` turn desktop control off with the hub unreachable, and end a waiting question or a running step. The person's own keys and pointer also end a click or typing; a single picture is ended by stop. |
| D-9. It runs unseen | No step runs unless the stop button is built; it and the sign show during each step. |

Accepted: a person at an unlocked computer paired to an adult can use it, as they can use the computer. A list of apps to refuse is short and
cannot name every app that holds secrets, so listing an app is the person's decision.

## Reuse check
| Prebuilt | Why not |
|---|---|
| `screencapture` | It writes the picture to a file, and no picture is stored. |
| `cliclick` | A third-party binary that does not check the app in front or the person's own input. |
| nut.js | A large native package for the same two system calls, with no per-app limit. |
| Desktop-control MCP servers | They hand a model the whole desktop, without a person's allow on each step. |

The program here is one short file over Apple's ScreenCaptureKit and event calls.

## Not in this slice
- A request from the hub or a model, and the hub's approval card.
- Any frame leaving the computer. Before one does, the hub must run the image safety check on it and withhold it when the check cannot run.
- An admin override of D-1, and Windows or Linux.

## Not proven
The tests use fakes. The macOS program compiles and has never been run: screen capture, input, the in-front and on-top checks and the
person's-input check need a person to grant Screen Recording and Accessibility and try them.

## Supersedes
"No stored frames: slice 1 has no screen capture at all" in the other computers threat review still holds for that slice. This slice adds
capture under rule D1 and changes nothing else there.
