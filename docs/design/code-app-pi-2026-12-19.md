---
title: "The Code app runs Pi, the same agent as the command line"
type: design
audience: developer
status: accepted
created: 2026-12-19
---

# The Code app runs Pi, the same agent as the command line

The web Code app switches its agent from OpenCode to Pi, pinned, with one shared definition of the agent's version, features and guards that the Studio coding lane (`pi-lane`) reads too. Sandbox, network lock, per-action approvals, tool brake, gateway and child and teen gates stay as they are.

Owner, 2026-12-19: "lets stick with pi, lets unifi web coding with cli coding, lets bring over the features from deepseek harness". DeepSeek Harness itself is not installed (DSH-01).

Architect: APPROVED 2026-12-19 (CODE-PI-01). Nothing here is built yet. The OpenCode driver has never run against a real OpenCode (`lib/codingOpencode.ts` says so) and CODE-AGENT-01 is open, so no person loses a working feature.

## The shared definition

A new public package, `getmaipai/commons/code-agent`, tagged on its own (`code-agent-vX.Y.Z`):

| File | Holds |
|---|---|
| `manifest.json` | pinned Pi version, each feature's tools and extension file, the default features |
| `package.json`, lockfile | the exact Pi install |
| `extensions/guards.mjs` | no file writes from the shell, no git writes (local commit allowed where the caller says so), stop on a repeated refused call, step budget |
| `extensions/approval.mjs` | the per-action ask (below) |
| `extensions/todo.mjs` | the todo list |

Consumers: `pi-lane` (its guards that only make sense for a benchmarked task, such as test protection and type-check scoring, stay in `pi-lane`), the Stack's sandbox image, and Home's driver, which reads the manifest. A feature becomes a default by editing `manifest.json` once, after it wins the comparison on the lane's benchmark tasks.

## Reuse check

Checked 2026-12-19, prebuilt first (org principle 6):

| Need | Prebuilt option | Verdict |
|---|---|---|
| Agent loop, file and shell tools, search, event stream | Pi (MIT), pinned | Used as is |
| Todo list | Pi's `examples/extensions/todo.ts` | Adapted: its terminal drawing is removed |
| Planning | Pi's `examples/extensions/plan-mode` | Not used: it works only in the interactive terminal. A read-only first turn needs no code in the agent |
| Subagents | `pi-fork` (MIT, vetted and pinned) | Used, with its child extensions set so the guards load |
| Per-action approval | Pi's `permission-gate.ts` example and its `tool_call` block event; RPC mode | The event is used. The example asks in the terminal, and RPC needs input streaming the Stack's exec lacks |
| Guards | `pi-lane`'s hooks, already run daily | The rules that apply to any session move into the package; nothing is written a second time |
| Keep OpenCode, or use DeepSeek Harness | | OpenCode cannot share these guards with the command line. DSH-01 rejects the harness |

A package is needed because three repos and the lane read the same files. No existing `commons` package (`ui`, `core`, `spec`) holds agent code.

## In the sandbox (`stack`)

`backend/sandbox/Containerfile` installs Node and Pi from the package's lockfile at a pinned commit and archive hash, and copies the extensions to a root-owned folder the agent user cannot change. OpenCode is removed. The agent window's interface is `pi` in place of `opencode`, and the driver lock matches `pi`. No new route.

## In Home

`lib/codingPi.ts` replaces `lib/codingOpencode.ts` behind the same `CodingAgent` seam. Each turn runs `pi --mode json` in the sandbox with:

- `--no-extensions --no-skills --no-prompt-templates --no-themes --no-mcp --no-context-files`, then only the package's extensions, so nothing in a repository can load code or instructions.
- One provider: the coding gateway, the session key from the environment, the tier header as today.
- `PI_OFFLINE=1`, telemetry and version checks off. The network lock is unchanged.
- Pi's JSON events mapped to the existing bridge events (text, command, file write, plan from the todo list, token counts).

Session mode maps to tools: plan mode gets read, grep, ls and todo only; ask and auto edit get the full set.

## Approvals

The brake decides, as today (`lib/toolBrake.ts`, CODE-BRAKE-01). No second ask flow exists.

`approval.mjs` checks every write, edit and command before it runs. The turn's process receives a list of grants. A call with no grant is blocked, reported, and ends the run; Home puts that exact action to the brake; an allow adds a single-use grant for that exact command or path and continues the session. The person is asked about the action before it happens, not about a whole turn. In auto edit the brake is asked once up front, as today, and a tainted session asks per command. A turn stops after 30 asks.

The extension is the approval step, not the security boundary. The boundary stays the sandbox: no network but the gateway, one workspace mounted, an unprivileged user.

A live ask inside a running process (Pi's RPC mode) needs input streaming in the Stack's exec, which does not exist. It is a later change if the restart cost matters.

## Features

| Feature | Web | Command line | Default |
|---|---|---|---|
| Search (`grep`, `ls`) | on with the default | same | set by the comparison |
| Todo list | feeds the app's Plan tab | recorded in the run receipt | set by the comparison |
| Planning turn | the existing plan mode | a read-only first turn | set by the comparison |
| Subagents | children are read-only; off until measured | one at a time | off |

## In the Code app's screen

Owner, 2026-12-19: "we'd also need that reflected in the ui". No new screen, surface or kit part.

The session transcript is the chat stream (`CodeThread` renders the kit's `thread.aui`), so activity there follows rule 9: tool disclosures are shipped assistant-ui Elements, passed data and copy only.

| Activity | Where | Part |
|---|---|---|
| Search | transcript | the thread's tool disclosure and grouping (`tool-call`, `tool-group`): pattern or folder, match count |
| Subagents | transcript | `subagent-list`, a message part: each child's task, state and time |
| Planning turn and todo list | the existing Plan tab, unchanged | the plan items `SessionTabs` already draws; the todo tool only supplies the data |

Outside the thread nothing changes, so rule 9b's surfaces gain no part. The transcript gains two part types, `search` and `subagent`, redacted on the way in like the others. A missing prop is added to `commons/ui` first. Checked in the preview at 390 and 1440 wide against the demo household.

## Child and teen gates

Unchanged, and none moves into the agent: the gateway's gate chain and safety floor, `requireCodingAccess`, the audience band passed to the brake, the grant dialog and the minor's floors (CODE-TEEN-01). No feature or default differs by age in the agent.

## Order

1. `commons/code-agent`, tagged.
2. `stack` sandbox image.
3. Home driver, with a test that runs the extensions and driver against a scripted model, then deletes the OpenCode driver.

Nothing ships to the live hub in this work.

## Supersedes

In `docs/design/local-coding-2026-10-17.md`: the paragraph "The agent: OpenCode, pinned" and each place that names OpenCode as the Code app's agent, its `opencode serve` HTTP driving included. People's own tools pointed at `/code/v1` (OpenCode among them) are unaffected. No rule changes.
