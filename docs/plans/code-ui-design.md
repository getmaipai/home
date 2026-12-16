---
title: "Code app screens: one design from four sources"
type: explanation
audience: developer
status: building (CODE-UI-04)
date: 2026-12-16
---
The Code app takes its row under the box from Claude Code (owner screenshot 12), its layout, cards and sessions list from the friend's app (owner references 1 to 10), and its control ideas from the 2026-12-15 notes. MaiPai's own theme and `docs/design/RULES.md` win over every source.

Sources: **CC** Claude Code screenshot 12; **F** friend's app, references 1 to 10; **P** [code-web-parity-2026-12-15.md](code-web-parity-2026-12-15.md); **S** [skydive-control-2026-12-15.md](skydive-control-2026-12-15.md); **V** [agent-voice-companion-2026-12-15.md](agent-voice-companion-2026-12-15.md). The fourth note, [muse-duet-gap-2026-12-15.md](muse-duet-gap-2026-12-15.md), adds nothing to Code.

## The row under the box (every Code screen)

| Place | Item | Look | Data | Source |
|---|---|---|---|---|
| Left | Folder | folder icon and the folder's last name; opens the folder popover (new session) or Runs in (session) | session repo | CC, F |
| Left | Computer | computer icon and the hub's name; text only while there is one computer | `runs_on.computer`, readiness `computer` | CC |
| Left | Branch | branch icon and the workspace branch; left out when the workspace is not a git repository | `runs_on.branch` (workspace `.git/HEAD`) | CC |
| Right | Model | the Stack's own words for the running coding model; left out when the Stack names none (rule E1) | context and readiness `model_name` | CC |
| Right | Effort | the level (Standard, Max); a menu when more than one is offered, plain words when one | session tier, offered tiers | CC, P |
| Right | Permission | Asks first, Edits by itself, Plans only, with one line of help each; "Edits by itself" in the attention colour | session mode | CC, P, V |
| Right | Context | ring and percent; tooltip "x of y tokens used" | context route | CC, S |

Quiet grey text, one row spanning the box. The readiness line sits above the box, whole, so it never splits the row (kit `footerAlign: "split"`, ui-v0.5.960).

## Screens and parts

- **Sessions list:** dot, title, folder, a state line ("Needs you · why", "Working", "Done 4 min ago"); no separate Needs-you filter button. (F, S, V)
- **New session:** one centred box with "What should we build?" and starting ideas; the folder popover holds the folder browser and uploads. No separate sheet. (F, P)
- **New session card:** inside a session, the new-chat keys (⌘ Shift O; browsers keep Command N for a new window) open a small card: Computer, Folder, "{name} may", Not now and Start. Start opens the new-session page with those picks; this chat stays as it is. (F)
- **Header:** session name in the middle; Stop while busy; Changes; Chat and Terminal as an icon switch. (F)
- **Transcript:** short, plain progress lines; routine steps folded into one line ("Read 1 file, ran 1 command"); the files-changed card under the reply opens the diff. Approvals, questions, stops and notices never fold. (F, P)
- **Waiting cards:** questions, permission asks and look requests sit above the box at its full width, not in the transcript; numbered keys 1 to 9 answer; no "Thinking" line while a session waits on the person. (F, P, S) A single question is the compact ask: "{name} asks", a short title, the choices side by side, and the box reads "Or type your own answer"; no step count or progress bar. (F)
- **Queued messages:** the person's own words above the box with Send now and Take back. (P, S, V)
- **Changes panel:** opens beside the chat from Changes or a changed file; diff per file. Apply to my folder lists the plan grouped as New, Changed and Removed; a finished apply is the same Confirmation with Undo as a checkpoint; a refusal is the kit status card naming the files. A Notes tab shows the project note the agent keeps, with Undo the last save and Remove. (F, P, S)
- **Find and @ files:** Command F opens a find box pinned at the top: "3 of 12", up and down, Enter steps, Done or Escape closes. @ opens the file list just above the box, the file name first and its folder under it. (F, P)
- **Read aloud:** the shared sentence player from Chat. (P, V)

## Left out on purpose

- Model choice in the row: Home holds no model data and makes no fit decision (rules E1, E4). The row names the model; choosing one stays in the Stack's screens.
- Second-computer picker: only one computer runs sessions today; the item stays plain text until a second host exists. (P: show the Computer row only with a second host)
- Drawing on screen, timed review pauses, video replay: rejected in S.
- Personality in status words or approval cards, and the companion's free text in coding prompts: rejected in V (prompt injection).
- New banners, toasts or dots for waiting sessions: rule S6.
- Mic in the box when the hub has no speech-to-text: the mic shows only once it is installed (Chat's own dictation, nothing leaves the home), never a dead button.
