# The coding component: where Home looks for the outside agents

Type: dev reference. Summary: the Stack installs the coding component (the Codex and Claude Code adapters, the programs they bring, the sandbox fence and the secret scanner). Home downloads and installs nothing; it finds the programs from one function and says plainly when the component is missing or incomplete. It judges no versions and raises no Repairs item.

## What Home does

- **One lookup.** `lib/codingAgentInstall.ts`: `partFolderFor(part)` names the folder (today `<data dir>/acp`, or `MAIPAI_ACP_DIR`) and `agentProgramPath("claude" | "codex" | "srt" | "gitleaks")` finds a program there first, then `MAIPAI_GITLEAKS_BIN`, then PATH. When the Stack lays parts out differently, only `partFolderFor` changes. The Studio's dev setup keeps working through the env override and PATH.
- **Read-only status.** `GET /api/code/agents` returns `state` (`not_installed`, `ready`, `incomplete`), a plain `line` with the next step, and one row per program (found or not). It only looks: it does not compare versions, writes nothing and raises nothing. `action` is always null: an admin installs or updates the coding component with the Stack.
- **Repairs.** Not raised here. A route that anyone signed in can call must not write or notify, and Home must not judge a part's health itself. When the Stack serves the coding component's state and health, they reach Repairs through `stackHealthSync` like its other items.
- **Refusals.** A missing secret scanner refuses a folder upload with a 503 and a hub-folder session start with a notice in the session, both with `GITLEAKS_MISSING_LINE` (reasons `secret_check_unavailable` and `secret_check_failed`).

## Reuse check of the Stack's status (2026-12-26)

Read in `getmaipai/stack` (`backend/src/rows/partDefs.json`, `lib/components.ts`) and Home (`lib/stackComponents.ts`, `lib/stackCodingPieces.ts`): the Stack serves a state, `install_block` and a failure sentence for each component it lists, and `stackCodingPieces.ts` is the pattern for reading them. Its list has no part for the Codex and Claude Code adapters, the fence or the secret scanner today, so there is nothing to read yet; the status above is a lookup of where the programs are. When the coding component carries them, read its `state`, `install_block` and `failure` from `listStackComponents()` by the id the Stack gives, replace the lookup-based `state`, and drop the lookup's `incomplete` judgement.

## Why there is no Home installer

Home first built its own pinned installer (staging, hash-checked lock, gitleaks download). It was removed: rules E1 and E3 of `docs/design/RULES.md` make install, update and every download link and checksum the Stack's, and the owner ruled that the Stack installs these programs as part of the coding component. Home holds no link or checksum, and does not judge versions (`ACP_ADAPTERS` still names the adapter packages for launching).
