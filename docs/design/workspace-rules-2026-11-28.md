# Workspace rules (WS1 to WS7)

Status: design record, architect ruling APPROVED 2026-11-28 (row `WORKSPACE-RULES-01`). Governs `WORKSPACE-STORE-01`. This is a design
record, not an entry in `RULES.md`: it becomes a hard rule only when Jesse adds it there with `Owner-approved`. Source: the LocalAI review
([plan](../plans/localai-port-plan-2026-11-27.md), "Workspace rules"), where writers had no file locks, `write_file` was
last-writer-wins, and anyone with write access could undo someone else's change.

## The rules

WS1. **Own workspace only.** A session writes only inside its own workspace. A shared household folder is read-only to a session
   unless its owner grants that session write access, for that session only. Chat rule 0 (the age band) outranks any grant, and failing closed is the default: no grant record, a revoked grant or an expired grant means read-only.
WS2. **One branch per session.** Code changes go on a branch that belongs to one session. Two sessions never share a branch. A
   person merges after a diff review.
WS3. **No blind overwrite.** Saving back to a shared file checks the version the session started from. If the file changed since,
   keep both versions, tell both sides, and let a person choose. There is no overwrite tool.
WS4. **Every change names its session.** Undo works on your own session's changes only, and never over a newer edit by someone else.
WS5. **Undo a whole run.** "Undo this run" reverts everything one session changed, as one step.
WS6. **No agent commands on the hub.** An agent's commands run in the sandbox, never on the hub's own machine. The only hub-side actions of the Code lane are Push and Create pull request (see `local-coding-2026-10-17.md`); they are person-triggered, not agent commands.
WS7. **Say it before doing it.** A risky tool writes "about to run X" to a journal first, so a restart never repeats it blindly.

## How a chat agent and a coding session share a household folder

- The household folder belongs to a person (or the household). Neither a chat agent nor a coding session owns it.
- Each gets its own workspace inside the folder's tree: a chat agent's under the person's agent area, a coding session's on its own
  branch. Reading the shared folder is allowed; writing to it is not, until the owner grants it.
- A granted write is per session and per folder, shown in the person's activity list with a one-tap revoke. A grant ends when the
  session ends.
- When both want the same file, the second save finds a changed version (WS3), keeps both copies, and says so to the chat and
  to the coding session. Neither wins silently.
- A chat agent in a child's or teen's context gets no write grant at all (rule 0: the age band outranks the grant, WS1).

## What already exists and what is missing

WS2, WS4 and WS6 are partly built (a branch and worktree per session, the activity record, the sandboxed Code lane). WS3, WS5 and
WS7 are not: no version check on a shared-file save, no whole-run undo, no pre-run journal (the package lifecycle journal row,
`PKG-LIFECYCLE-JOURNAL-01`, is the first journal). WS1's grant list has no storage yet.

## Architect answers (2026-11-28)

- WS1 does not conflict with `RULES.md` rule 0, rule 9 or rule 11 or the shipped-parts rule.
- A grant per session is enough. A standing grant per person needs its own ruling before anyone builds it.
- WS6 holds for the hub-side Code lane as built once it says "agent commands" and names Push and Create pull request as the only hub-side actions; no separate ruling.
