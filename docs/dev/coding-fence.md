# The fence for outside coding agents

Type: dev reference. Summary: Claude Code and Codex run inside a file and network fence. They read and write only the session's workspace and their person's own config home, and reach only their provider's hosts. This page says what that covers and what it does not.

## What the fence does

- **Engine.** The maintained `@anthropic-ai/sandbox-runtime` (`srt`, version pinned in `FENCE_RUNTIME` in `backend/src/lib/codingFence.ts`). It uses `sandbox-exec` on macOS and bubblewrap on Linux. Install it into the ACP adapter root (`MAIPAI_ACP_DIR`, default `<data dir>/acp`) next to the adapters: `npm install @anthropic-ai/sandbox-runtime@0.0.84`. It is downloaded, never vendored. A version bump needs the self-test and `bun test tests/codingFence.test.ts` to pass again.
- **Files.** Home writes one settings file per launch and starts the adapter as `srt -s <file> -- <adapter>`. Reads are denied under `/Users`, `/Volumes`, `/home`, Home's data dir, the coding workspace root and the install dir, then re-opened for the session workspace, the person's `<data dir>/coding-accounts/<personId>/`, the ACP adapter root and the `node` install. Writes are allowed only in the workspace and the person's config home.
- **Own sign-in folders, precisely.** The program may read and write exactly three folders of its person: `coding-accounts/<personId>/home`, `/claude` and `/codex` (its login files, history, caches). Nothing else in that person's folder is open. The operating system cannot tell the program from a command the program starts, so a `cat` the program runs on its own login file is not stopped there. Two things limit it: Home's ask check (`outsideFenceRefusal`) answers no, with a plain "that is your sign-in folder" line, to any file or command ask that names the folder, and the network leaves only for the provider the person already signed in to.
- **Ask check.** `outsideFenceRefusal(ctx, ask)` in `codingOutside.ts` refuses a file read, file write or command that names Home's data folder, any config home, another work folder or a way out with `..`, whatever the level. The program is told no and no card is shown. The session's own work folder passes. This is the second layer; the real program ran `cat` with no ask, so the operating system fence stays the first.
- **Commands the agent runs.** A shell command the agent starts inherits the same fence.
- **Network.** Everything is denied except the worker's provider through the runtime's allowlist proxy: Claude Code reaches Anthropic hosts, Codex reaches OpenAI hosts (`PROVIDER_HOSTS`). Local servers and every other host are refused.
- **Modes.** Claude `bypassPermissions` and Codex `danger-full-access` or "never ask" are never allowed for any worker or person, admin included. `assertModeAllowed` refuses them and there is no setting that turns them on. Home sends the asking default only.
- **Second layer.** The CLIs' own OS sandboxes cannot nest inside this one (`sandbox_apply` fails when already sandboxed, measured on macOS), so the second layer is Home's approval card and the default permission mode.
- **Off when it cannot run.** The first use runs a self-test with a real sandboxed child (reads a file it was given, fails to read a canary beside it). If the platform is not macOS or Linux, the runtime is not installed or the self-test fails, Claude Code and Codex are not offered, not created and not started, and the person reads: "This coding agent is not available on this computer right now. Ask an admin to check Settings, Accounts, then try again." The real adapter never starts without the fence.
- **Logging.** The fence logs nothing: no host, no person id, no debug flag. The adapter's stderr tail stays in memory.

## What the fence does not cover

It does not cover:

- **Path metadata.** Existence, size and modified time of paths stay readable so the program can resolve its own folders. File contents and directory listings are denied.
- **A root or kernel escape.** The fence is a process sandbox, not a virtual machine. A bug in the OS sandbox or a process running as root is outside it.
- **Windows.** Reported unavailable. Linux has the same settings through bubblewrap but has not been measured on a hub; treat it as unverified until the self-test and these tests have run there.
- **The provider.** What the person sends to Anthropic or OpenAI is theirs to decide; the adult-only and per-person credential rules apply (see the coding settings).
- **Readable system paths.** Reads outside the denied roots (system libraries, `/etc`, other top-level folders on a hub with data outside `/Users`) are allowed. Put hub data under the data dir, never in a world-readable path.
- **Files the person puts in the workspace.** The agent can read and change those, by design.
- **Local Claude and Codex logins on this computer.** The operator's logins are never handed over (see `codingPersonHome.ts`); the fence only stops a read by path.

Tests: `backend/tests/codingFence.test.ts` (real sandboxed child on macOS and Linux with the runtime present).

## Full access level (outside agents only)

Type: dev reference. Summary: a per-session level, chosen by the adult who owns the session, that stops Home's asks inside the session's own folder and nowhere else.

- **Reuse.** It extends the brake mode `do` that `auto_edit` already uses (`codingBridge.ts`); it adds no new mechanism. Code: `lib/codingFullAccess.ts`.
- **Who and when.** `PUT /api/code/sessions/{id}/mode` with `mode: "full_access"` and `confirm: "allow"` (the second yes, audited as `mode:full_access`). Only the owning adult, only on a Claude Code or Codex session. The response carries `mode_warning`, the one line to show. A create with this mode is refused, there is no default and no stored preference, so every new session starts asking.
- **Hidden until it can work.** `GET /modes` lists it only while the admin switch `coding.allow_full_access` (household, default on) is on and the fence passes on this computer. A request while either is false returns 400 with a plain line.
- **What it removes.** Home's ask for a read, file write or command whose paths stay in the session folder (`outsideFenceRefusal` returns null). A path outside it is denied, not asked. Pushes, new websites and pull requests still ask. If the switch goes off or the fence stops passing, the next ask is asked again and the stored mode is written back to `ask`.
- **The programs.** They stay in their own asking mode (Claude `default`, Codex `read-only`); Home's brake answers yes. Claude `bypassPermissions` and Codex full access remain refused.

## Supersedes

Nothing is removed. It replaces no existing level: `auto_edit` and `unattended` keep their meaning, and Full access differs only in that the program itself keeps asking while Home answers inside the fence, for outside workers.
