# Folder picker Apply: design (2026-12-16)

Points 18 to 20 and 25 of the hub folder picker safety note, worked out. A `hub_folder` session works on a copy; Apply writes its changes into the source folder inside the person's own `projects`.

## Flow
1. `POST /api/code/sessions/{id}/apply`, the person's own click in their own browser (never a device token, never a tool: there is no tool). Brake effect `apply_to_folder`, always asked, never an allowance.
2. Plan: from the import manifest (path and content hash at copy time) and the workspace now: added, modified, deleted. Only paths in the manifest may be deleted. Paths pass the same deny list as import; `.git`, secrets, links and build folders are never written or removed.
3. Check: every target must still hash to the manifest value (added targets must not exist). Any difference refuses the whole Apply and names the files.
4. Snapshot: the old bytes and mode of every target, and the plan, are written to `data/coding/apply/<session>/` (outside `projects` and the sandbox mount) and flushed, ending with a `journal.json` state `prepared`.
5. Write: state `writing`; each file is written to a temporary name beside its target, flushed, the target re-hashed immediately before the rename, then renamed. A mismatch at that moment rolls everything back. State `done` last.
6. Crash or power loss: at start, any journal in `writing` is rolled back from the snapshot, so the folder is fully old or fully new. `prepared` is discarded.
7. Undo: restores the snapshot if every applied file still hashes to what Apply wrote; otherwise it refuses and names them. The snapshot is kept 7 days, then removed with the session's other data.
8. Fallback: "Download patch" gives the diff; it writes nothing.

## Walking safely
Every path component is `lstat`ed, files open with `O_NOFOLLOW`, device and inode are rechecked, parents are created only under the source root, and a symlink anywhere on the path refuses.

## Records and logs
One `coding-event` `folder_apply` {files, added, deleted} for the person; household log `coding.folder_applied` with no path or person. A refusal logs a reason code only. (The event kinds need a `commons/spec` tag first.)

## Failing tests first
Original changed since copy; changed between check and rename; kill after the second rename then restart; a deleted path not in the manifest; symlinked parent; Undo after a hand edit; a paired device and another person are refused.

## Supersedes
Nothing. It extends section 4 (Apply) and the conflicts in section 5 of the safety note.

## Reuse check
Link-safe opens come from `workspaceFs.ts`, used as they are. `restoreStaging.ts` swaps a whole data directory at boot and cannot swap a few files inside a person's folder that may hold files the session never copied, so Apply keeps its own per-file journal; it follows the same rule (stage, flush, rename, state file last). `instanceLock.ts` is one lock for the whole hub process, so Apply takes its own per-folder lock in the journal directory, with the same stale-owner check.

## More conditions
- Undo is the same `apply_to_folder` brake: the person's own click, never a device token or a tool.
- One lock per source folder: two sessions from the same folder cannot Apply at once (failing test first).
- Snapshots stay out of household backups, and deleting a person removes them.
- The `commons/spec` event-kind tag lands before any Home code.

Architect verdict (2026-12-16): APPROVED.
