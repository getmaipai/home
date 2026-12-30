# The coding component: where Home looks for the outside agents

Type: dev reference. Summary: the Stack installs the coding component (the Codex and Claude Code adapters, the programs they bring, the sandbox fence and the secret scanner) and owns what it is called. Home downloads and installs nothing; it finds the programs from one lookup and shows one readiness item.

## What Home does

- **One lookup.** `lib/codingAgentInstall.ts`: `codingProgramsFolder()` names the folder (today `<data dir>/acp`, or `MAIPAI_ACP_DIR`) and `codingProgramPath(name, { override })` finds an executable by the name its caller runs it under: the caller's own override when that file exists, then `node_modules/.bin/<name>` and `bin/<name>` in the folder, then PATH. The login probe and sign-in start pass `claude` or `codex`; the secret scanner passes `gitleaks` with `MAIPAI_GITLEAKS_BIN` as its override (`secretScannerPath()`), so a pinned Studio binary still wins. The lookup knows no part names. When the Stack lays programs out differently, only the folder function and those two paths change.
- **One readiness item.** `lib/codeReady.ts` has an `agents` item, marked `optional` so it never keeps Code from being ready: `CODING_COMPONENT_MISSING_LINE` when an adapter launcher is not there (the same `acpInstalled` check session start makes), `GITLEAKS_MISSING_LINE` when the scanner is not found, else "installed". There is no status route.
- **Refusals.** A missing secret scanner refuses a folder upload with a 503 and a hub-folder session start with a notice in the session, both with `GITLEAKS_MISSING_LINE` (reasons `secret_check_unavailable` and `secret_check_failed`).
- **Not here:** names, descriptions, package paths and versions of the Stack's parts, version verdicts and Repairs items. Those are the Stack's; when it serves the coding component's state and health (`listStackComponents()`, `stackHealthSync`), read them instead of this lookup.

## How a hub gets it (PREP-37)

The Stack holds the programs, versions, checksums and downloads in its `scripts/coding-component/`. Home's installer runs that step from the Stack source it has just fetched, into `<install_root>/.coding` with the hub's Bun, and both service definitions set `MAIPAI_ACP_DIR` to that folder. A Stack already built from the same pin is built once more after a failed step, so a failed download is retried. Nobody's sign-in is installed: each person signs in from Home.

After a ship, on the hub and without a sign-in: `/usr/local/maipai-home/.coding/node_modules/.bin/codex-acp` and `.../codex` exist, and the Code readiness item for agents reads installed.

## Why there is no Home installer

Home first built its own pinned installer. It was removed: rules E1 and E3 of `docs/design/RULES.md` make install, update and every download link and checksum the Stack's, and the owner ruled that the Stack installs these programs as part of the coding component. The Stack's part list has no part for them today, and no part type that installs a Node package; that is Stack-side work.

On a fresh hub, `claude` has no shim in `node_modules/.bin` (its program sits inside a package folder), so the login probe finds it only if the Stack puts a `claude` entry in the folder or the person has it on PATH.
