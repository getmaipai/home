# The coding component: where Home looks for the outside agents

Type: dev reference. Summary: the Stack installs the coding component (the Codex and Claude Code adapters, the programs they bring, the sandbox fence and the secret scanner) and owns what it is called. Home downloads and installs nothing; it finds the programs from one lookup and shows one readiness item.

## What Home does

- **One lookup.** `lib/codingAgentInstall.ts`: `codingProgramsFolder()` names the folder (today `<data dir>/acp`, or `MAIPAI_ACP_DIR`) and `codingProgramPath("claude" | "codex" | "srt" | "gitleaks")` finds a program there (`node_modules/.bin/<name>`, `bin/<name>`), then `MAIPAI_GITLEAKS_BIN` when that file exists, then PATH. The login probe, the sign-in start and the secret scanner all use it. When the Stack lays programs out differently, only the folder function and these two paths change. The Studio's dev setup keeps working through the env override and PATH.
- **One readiness answer.** `lib/codeReady.ts` has an `agents` item. `codingProgramsMissing()` returns the one sentence: `CODING_COMPONENT_MISSING_LINE` when an adapter launcher is not there (the same `acpInstalled` check session start makes), `GITLEAKS_MISSING_LINE` when the scanner is not found, else null. The item never keeps Code from being ready, because the outside agents are optional. There is no separate status route.
- **Refusals.** A missing secret scanner refuses a folder upload with a 503 and a hub-folder session start with a notice in the session, both with `GITLEAKS_MISSING_LINE` (reasons `secret_check_unavailable` and `secret_check_failed`).
- **Not here:** names, descriptions, package paths and versions of the Stack's parts, version verdicts and Repairs items. Those are the Stack's; when it serves the coding component's state and health (`listStackComponents()`, `stackHealthSync`), read them instead of this lookup.

## Why there is no Home installer

Home first built its own pinned installer. It was removed: rules E1 and E3 of `docs/design/RULES.md` make install, update and every download link and checksum the Stack's, and the owner ruled that the Stack installs these programs as part of the coding component. The Stack's part list has no part for them today, and no part type that installs a Node package; that is Stack-side work.

On a fresh hub, `claude` has no shim in `node_modules/.bin` (its program sits inside a package folder), so the login probe finds it only if the Stack puts a `claude` entry in the folder or the person has it on PATH.
