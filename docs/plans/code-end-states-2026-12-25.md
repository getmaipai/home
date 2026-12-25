# CODE end states: the Code screen goes, then `coding_messages` (2026-12-25)

Type: design record, never published. Status: proposed, awaiting the architect. Design only; no code, no flag change. `coding.read_from_parts` stays OFF everywhere.

Summary: the Code screen is deleted only when chat does every job it does, proven by a reachability checklist. `coding_messages` is dropped only after a verified encrypted archive, a zero-divergence release and the owner's yes. The screen goes first; the table second. Rollback after the drop is restore only.

Sources: `code-08-end-state-2026-12-24.md`, `code-09-filtered-view-2026-12-24.md`, `code-redirect-step7-2026-12-24.md`, `code-one-store-step6-2026-12-24.md`, `docs/design/RULES.md` rules 1, 9 and 12 (the Code port list). No rule needs a change: this note only sequences what rule 12 already allows.

## Supersedes

Nothing. It fills in the last two steps of the CODE-08 and CODE-09 notes and fixes their order (screens, then table). Where those notes say "step 9" for both, this note splits it into steps 9a (screens) and 9b (table, which is step E of the CODE-08 note).

## 1. Step 9a: the Code screen becomes the chat Code filter

**End state.** There is one surface: the chat list's Code filter (`GET /api/conversations?kind=workspace`) and the chat thread with its workspace tabs. The rail row and All apps entry are gone. `/apps/code` and `/apps/code/<id>` show the one plain "moved" page (rule 12: redirect for one full release, then the moved page). `SessionList`, `SessionView`, `SessionRow`, `codeFilteredList.ts` and the list adapter are deleted. The `/api/code/sessions/*` routes stay: chat's workspace tabs and thread read them today (`ChatWorkspaceTabs`, `ChatThread`), and C16 keeps them. Verdict: delete screens, never routes.

**What the screen does that chat must do first.** Each row is a job. The checklist is the gate; "to prove" means no evidence yet that chat does it.

| Job | Chat today | Needed before deletion |
|---|---|---|
| Approval cards (allow once or for the session, deny) | `chatCodeCards.tsx` renders held requests in the thread | Key-driven test in chat, not only in `CodeThread` |
| Question cards (numbered options, suggested answer, receipt) | Same file, `QuestionFlow` | Same test |
| Terminal tab, behind the Stack gate and the guardian rule | `ChatWorkspaceTabs` offers it when `terminal_allowed` | A minor still gets no tab (test with the guardian-held switch) |
| Changes, Files, Notes, Plan, Unattended tabs | Panel tabs from `useCodingPanel`; Unattended and Terminal added in `ChatWorkspaceTabs`; drawer on a phone | Apply, undo of an apply and checkpoint undo each reachable (to prove) |
| Session list filters: Needs you, archived toggle, search, day groups | Code filter shows rows; the extra filters live only in the Code list screen | Needs you and archived reachable in chat's list (to prove); `needs_you=1` already planned in CODE-09 |
| Workspace picker, new session with place, folder and first task | "Change workspace" and start in the chat header menu | New session with folder import limits and mode choice reachable (to prove) |
| Retry, resume, stop, queue, voice, find in session, handoff download | Retry, stop and slash commands present in `ChatThread` and the code cards | Each named in a test that opens it from chat (to prove) |
| Rename, pin, archive, delete with Undo | Chat's own row menu, mirrored | Mirror test both ways |
| Gate: teen, child, demoted owner, admin on a child's data | Server returns empty list and 404 | Same bytes through the moved page; no count anywhere |

**Reachability checklist (the gate for 9a).** The table above is a sample, not the gate. The gate is the checklist file: every item of rule 12's port list (including sandbox and mounts, storage cap, modes, the restart-surviving queue, usage ring, tests stamp, trash and purge, the record of who did what, readiness and pause, stream replay) has one test that starts from the chat list or a chat link, opens the thing and does it. The checklist file lists each item with its test name. A failing or missing item blocks the deletion. A link check proves every address in the CODE-09 table (rail, `/apps/code`, `/apps/code/<id>`, `?conversation=`, `/notes`, `?tab=terminal`, notification link) lands somewhere that works.

**Release count.** Rule 12 says redirect for one full release, then the moved page. This note asks for one full release on `moved_page` before deletion, which is stricter, not an extra rule.

**What stays until parity.** The `coding.legacy_redirect` key and its `off` value; the Code screens; the rail row under `filtered_view`; the old routes. All stay until the checklist is complete and one full release has run on `moved_page` with the old-address open count recorded (counts only). Only then, with the owner's yes (rule 12), the screens go in one commit that also removes the `off` and `filtered_view` values. Rollback of 9a: revert the commit; no data changes.

**Verdicts.**
- Order: screens before table. Chat still reads message routes, so the table cannot go first.
- The rail row leaves in 9a, not before (rule 12: Code leaves the sidebar at the filtered-view step).
- No new route, table or banner.

## 2. Step 9b: prerequisites to delete `coding_messages`

The drop covers `coding_queued_messages` too (rule 12). It is archived in the same file and gets the same matched check, the same erasure and trash tests, and its writers leave the retention list in the same release. Everything below that names `coding_messages` applies to both tables.

Order, fixed. Nothing starts before the one before it finished.

1. Step E household ON: keys 1, 2 and 3 are ON on the household hub, each told to the owner, with who, when and the counters recorded in `data-scratch/runs/`.
2. One full release with the sweep and the compare at zero divergence, and the counters (fallback, failed, `tooLarge`, `unplaced`) at zero.
3. The seq-duplicate count check (section 4).
4. The verified archive (section 3).
5. The owner's yes (section 5).
6. The drop migration, alone in its release.
7. Reader 9 moves to the copy, the second delete goes, rows 10 and 11 follow.

**What the sweep and the deletion paths count before the drop.** The `coding.parts_sweep` job compares per session count and checksum of `conversation_turn_parts` against `coding_messages`, whole session at a time, ids and counts only. It must read zero for a full release. The paths that delete from `coding_messages` today (person erasure in `personLifecycle.ts`, trash purge in `trash/codingSessions.ts`, the parts erase in `codingTurnPartsErase.ts`) each log counts for both tables, and a test shows the two counts agree per session. Any nightly purge that removes a session does the same. The retention proof (`retentionProof.test.ts`, `gate/retention.ts`) keeps listing the writers of both tables until the drop release, which removes the old table's writers and its list entry together.

## 3. The verified archive

**What is archived.** The whole database as `VACUUM INTO` a temp file, so one tested primitive and one format, not a new exporter. It holds `coding_messages`, the copy and everything else, so a restore is a normal restore. Verdict: whole database, not a table export.

**Where.** Encrypted with the backup key by the same call `runBackup` uses (`encryptFile`), in the backup folder inside the home. The file takes its own suffix, `.archive.enc`, and lives in its own `code-archive/` subfolder, so `listBackups`, `pruneBackups`, the size cap, `runBackupAndMirror` and the class-file mirror never see it; a test lists the backup folder and shows none of them touches it. It is never mirrored outside the home. A small manifest sits beside it, written last, so an archive without a manifest counts as not made.

**Manifest fields.** Schema version; created time; the sha256 of the encrypted file; row counts of `coding_messages` and `conversation_turn_parts`; session count; the expiry (the end of two releases after the drop). Counts only, no text, titles or ids.

**Restore test (must pass before the yes).** Decrypt through `restoreBackup` into a temp path; run `PRAGMA integrity_check`; open it and check the manifest counts match; run the whole-database compare on it, EQUAL; then run the converter on it and show the parts it makes equal the copy. The test also runs once on a real old backup taken before migration 0293. A failed step leaves the table in place and raises one Repairs line that says what failed and what to do.

**Checksum.** Recomputed from disk at the moment of the yes, so a file changed since the test shows.

**Expiry and erasure.** At expiry the archive and its manifest are deleted. A person erased after the archive is handled by deleting the archive early or re-applying the erasure on restore; the privacy page says so (CODE-08 step E).

**Verdict.** The archive is made by the drop release itself on every hub, before the migration, not by hand. The migration refuses to run when the archive or its test failed. A fresh install has no `coding_messages` rows and writes no archive.

## 4. The seq-duplicate check

`bun run scripts/code08-seq-duplicates.ts <data dir>` opens `hub.db` of a copy read-only and prints counts: sessions, messages, sessions with duplicates, duplicate groups, extra rows, sessions with gaps, missing seqs. It refuses the live data directory. Today `coding_messages` has only a plain index on `(session_id, seq)`.

Gate for a unique index on `(session_id, seq)`: run on a copy of the newest household backup and on the largest dev copy. `sessionsWithDuplicates=0` allows the index, as an additive migration in its own release. Any other number blocks it, and a repair that renumbers by created time then id runs on the copy first, with a test, until the count reads zero. Gaps do not block; the converter must keep them. The unique index is optional for the drop: the drop's matched check compares counts and checksums, never seq alone. Verdict: the index waits for a zero count and is not a prerequisite.

## 5. The owner's yes

**Who.** The owner (Jesse). A peer message or a setting never stands in for it (rule 12).

**How asked.** Through the wizard, one question, in the turn that would ship the drop release. Never standing, never carried over from an earlier answer.

**What is shown.** Sessions and messages in the table; the sweep result and the three counters; the archive size, checksum, restore-test result and expiry; the sentence "after the drop, going back means restoring the archive, and messages written after it are lost"; the release the drop rides in. A "no" or no answer changes nothing.

## 6. Rollback and failure cases

Rollback before the drop: key 2 back to the old order; both tables are complete. After the drop: restore the archive only. Verdict: no rename-first soft drop, because a readable renamed copy would need every erasure path to keep covering it; the encrypted archive is closed to the app.

| Failure | Result |
|---|---|
| Disk too small for the archive (needs about two times the database) | No archive, no drop, one Repairs line |
| Archive checksum differs at the yes | Yes not asked; archive made again |
| Restore test fails | No drop; failing step named |
| A session has rows not matched by parts | Migration refuses; backfill reruns |
| Counters not zero | Step 2 restarts its release |
| Crash during the migration | One transaction; table intact; archive kept |
| Ship fails after the drop | `ship.sh` rolls back the app, not the data; restore the archive |
| Old backup restored later | The converter runs in the restore path and shows its normal status line (new work: `restoreBackup` only decrypts today, so the drop brief adds the hook and a test on a real old backup) |
| Archive deleted early | Rollback is lost; the yes text says so |
| Duplicate seqs found | Index blocked; repair on copy first |

## 7. What is not done

No deletion, flag change or ship here. No change to rules, the redirect values, approval card design or the model prompt. `coding_sessions`, `coding_events` and `coding_computers` stay (rule 12).

## 8. Open questions

1. Whether the update path already has a pre-migration step that can write the archive. Recommended: the drop brief checks first and adds one small hook if not, in its own landing.
