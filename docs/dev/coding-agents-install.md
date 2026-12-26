# Installing the outside coding agents

Type: dev reference. Summary: Codex and Claude Code run through two pinned ACP adapters plus a sandbox runtime. One optional add-on installs all of them into `<data dir>/acp` from a checked lock, on macOS and Linux, and a wrong version shows a plain Update message.

## What gets installed

- `@agentclientprotocol/claude-agent-acp` 0.119.2 and `@agentclientprotocol/codex-acp` 2.18.0 (the versions in `ACP_ADAPTERS`, `lib/codingAcp.ts`).
- The Claude Code and Codex programs for this platform, which the adapters bring as optional packages (darwin and linux, arm64 and x64).
- `@anthropic-ai/sandbox-runtime` 0.0.84 (`FENCE_PART`), the fence described in `coding-fence.md`.

Everything lands in `acpRoot()` (`<data dir>/acp`, or `MAIPAI_ACP_DIR`). Nothing is written to a global npm, bun or PATH location, and nothing is vendored in the repository.

## How it is pinned

`backend/src/lib/acpPins/package.json` names the exact versions. `bun.lock` beside it holds the registry SHA-512 of every package for every platform. `pins.json` holds the SHA-256 of that lock, and Home refuses to install from an edited lock. The install copies both files to a staging folder, runs `bun install --frozen-lockfile --ignore-scripts --production` (which fails on any hash mismatch), checks each version and program on disk, writes launchers into `node_modules/.bin`, then swaps the staging folder in. A failed install leaves the old folder untouched.

Change a pin: edit `package.json`, then `bash scripts/acp-pins.sh refresh`. `bash scripts/acp-pins.sh check` verifies they agree.

## Using it

- `lib/codingAgentInstall.ts`: `agentInstallStatus()`, `installAgents()`, and `agentProgramPath("claude" | "codex" | "srt")`, the one resolver (hub folder first, then PATH) used by the login probe, the sign-in start and the launch.
- Routes: `GET /api/code/agents` (status, any signed-in person), `POST /api/code/agents/install` (owner or admin). The status carries a plain `line` and an `action` of `install` or `update`.
- Tests: `backend/tests/codingAgentInstall.test.ts` use a local fixture archive; the gate never touches the network.
