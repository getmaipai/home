# Installing the outside coding agents

Type: dev reference. Summary: Codex and Claude Code run through two pinned ACP adapters plus a sandbox runtime. One optional add-on installs all of them into `<data dir>/acp` from a checked lock, on macOS and Linux, and a wrong version shows a plain Update message.

## What gets installed

- `@agentclientprotocol/claude-agent-acp` 0.119.2 and `@agentclientprotocol/codex-acp` 2.18.0 (the versions in `ACP_ADAPTERS`, `lib/codingAcp.ts`).
- The Claude Code and Codex programs for this platform, which the adapters bring as optional packages (darwin and linux, arm64 and x64).
- `@anthropic-ai/sandbox-runtime` 0.0.84 (`FENCE_PART`), the fence described in `coding-fence.md`.

- gitleaks 8.30.1, the secret check before Push, pull requests and folder uploads. It is a Go program, so it is pinned in `acpPins/gitleaks.json` (one release asset per platform with its SHA-256). Home checks the download against that hash before unpacking it to `<data dir>/acp/bin/gitleaks`.

Everything lands in `acpRoot()` (`<data dir>/acp`, or `MAIPAI_ACP_DIR`). Nothing is written to a global npm, bun or PATH location, and nothing is vendored in the repository.

## How it is pinned

`backend/src/lib/acpPins/package.json` names the exact versions. `bun.lock` beside it holds the registry SHA-512 of every package for every platform. `pins.json` holds the SHA-256 of that lock, and Home refuses to install from an edited lock. The install copies both files to a staging folder, runs `bun install --frozen-lockfile --ignore-scripts --production` (which fails on any hash mismatch), checks each version and program on disk, writes launchers into `node_modules/.bin`, then swaps the staging folder in. A failed install leaves the old folder untouched.

Change a pin: edit `package.json`, then `bash scripts/acp-pins.sh refresh`. `bash scripts/acp-pins.sh check` verifies they agree.

## Using it

- `lib/codingAgentInstall.ts`: `agentInstallStatus()`, `installAgents()`, and `agentProgramPath("claude" | "codex" | "srt" | "gitleaks")`, the one resolver (hub folder first, then PATH) used by the login probe, the sign-in start and the launch.
- Routes: `GET /api/code/agents` (status, any signed-in person), `POST /api/code/agents/install` (owner or admin). The status carries a plain `line` and an `action` of `install` or `update`.
- Tests: `backend/tests/codingAgentInstall.test.ts` use a local fixture archive; the gate never touches the network.

A hub with no secret check tool refuses a folder upload with a 503 and the sentence "The secret check tool is not installed on this home. Ask an admin to install it in Settings, Coding agents." (`GITLEAKS_MISSING_LINE`), and Push and pull request say the same.

## Why this is not a Stack part (reuse check, 2026-12-26)

Read in `getmaipai/stack` (`backend/src/rows/partDefs.json`, `lib/components.ts`, `lib/componentsDoc.ts`, `media/pins.ts`) and Home's `lib/stackComponents.ts`:

- The Stack's component list has two kinds, `model` and `lora`. Its tools are of two shapes only: one pinned archive per platform unpacked into the Stack's engine folder (ffmpeg, fpcalc) and hashed PyPI requirement files installed with uv (yt-dlp, shazam-signature). No part definition installs a Node package or a CLI from npm, so the Codex and Claude Code adapters, and the programs they bring, have no Stack part to reuse.
- gitleaks is one Go archive per platform, the same shape as ffmpeg and fpcalc, so a Stack part for it could be written the same way. None exists today. It would also install on the Stack's computer, which can be a different computer from the hub, while the scan reads the hub's own clean copy of a session; so a Stack part would need the scan to run where the Stack is. That is a design change, not a reuse.
- The agents also read the household's per-person logins and run in the hub's data folder next to Home's own files, which a Stack part never does.

So Home keeps its own pinned install for these three things. Whether Home may hold their download links and checksums (rules E1 and E3 of `docs/design/RULES.md`) is a separate open question for the owner; if the answer is no, the fix is a Stack part by id, which needs the Stack-side work above first.

## Progress and trouble

While an install runs it is one item, "Coding agents", on the install strip (`setAgentsInstall` in `lib/installStatus.ts`). A failed, broken or out-of-date install is one Repairs item (source `coding`, key `agents_install`, fix "Install or update") raised and closed through `lib/issues.ts`; the status route reads it back, so the module keeps no failure state of its own.
