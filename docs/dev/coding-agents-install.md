# The coding component: where Home looks for the outside agents

Type: dev reference. Summary: the Stack installs the coding component (the Codex and Claude Code adapters, the programs they bring, the sandbox fence and the secret scanner). Home downloads and installs nothing; it finds the programs from one function, says plainly when the component is missing, out of date or incomplete, and raises one Repairs item.

## What Home does

- **One lookup.** `lib/codingAgentInstall.ts`: `partFolderFor(part)` names the folder (today `<data dir>/acp`, or `MAIPAI_ACP_DIR`) and `agentProgramPath("claude" | "codex" | "srt" | "gitleaks")` finds a program there first, then `MAIPAI_GITLEAKS_BIN`, then PATH. When the Stack lays parts out differently, only `partFolderFor` changes. The Studio's dev setup keeps working through the env override and PATH.
- **Read-only status.** `GET /api/code/agents` returns `state` (`not_installed`, `ready`, `wrong_version` meaning an update is available, `broken` meaning incomplete), a plain `line` with the next step, and one row per program. `action` is always null: an admin installs or updates the coding component with the Stack.
- **Repairs.** A broken or out-of-date component raises one item (source `coding`, key `agents_install`) through `lib/issues.ts`; a ready one closes it. A hub that never added the component has no item.
- **Refusals.** A missing secret scanner refuses a folder upload with a 503 and a hub-folder session start with a notice in the session, both with `GITLEAKS_MISSING_LINE` (reasons `secret_check_unavailable` and `secret_check_failed`).

## Why there is no Home installer

Home first built its own pinned installer (staging, hash-checked lock, gitleaks download). It was removed: rules E1 and E3 of `docs/design/RULES.md` make install, update and every download link and checksum the Stack's, and the owner ruled that the Stack installs these programs as part of the coding component. The versions Home was tested with stay in code (`ACP_ADAPTERS`, `FENCE_PART`) so it can say an update is available; no link or checksum is held here.
