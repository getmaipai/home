# CODE-08 end state: from primary-read copy to one store (2026-12-24)

Type: design record, never published. Status: approved with architect conditions C40 to C50. Steps A and B may be briefed now; steps C to E each get a brief only after the architect has re-read their sections. Design only; no code, no flag change. `coding.read_from_parts` stays OFF everywhere.

Summary: once readers 1 to 7 read `conversation_turn_parts` behind `coding.read_from_parts`, two readers remain on `coding_messages`: the turn-engine context (8) and the startup settle (9). This note says why, then lays out five steps (A to E), each landable alone with a proof and a rollback, that end with the copy as the one store and `coding_messages` deleted. A person sees nothing change until step E.

Sources: `code-one-store-step6-2026-12-24.md`, `code-redirect-step7-2026-12-24.md`, `code-09-filtered-view-2026-12-24.md`, conditions C11 to C19 of the step 6 review, `docs/design/RULES.md` rules 1 (fourth amendment), 9 and 12.

## 1. Readers 8 and 9, and why they stayed

**Reader 8, the turn-engine context.** `codingTurns.ts` reads the whole transcript to find the newest compaction marker and rebuild what the model is told (the marker text plus the kept messages), to resume, to compact, to dedupe changes and to decide `hasPrior`. `codingOpencode.ts`, `codingPi.ts` and `codingContext.ts` feed on the same list. It stayed because it must read what was written a moment ago (read-your-writes) and because a wrong read changes the prompt, which no screen shows and no person would notice.

Plan: move it in step D, after the write order is inverted (step C), so a read can never lag a write. It reads through one internal reader with no actor and no read gate; a test proves no route imports it. Admission stays where it is (adult owner). It builds the context from the copy only while the whole-session compare is EQUAL right now; otherwise from `coding_messages`, counted. Until step D it keeps `coding_messages`.

Risk: the model sees a different context. Proof: a byte-identical context test over every transcript shape (empty, one turn, many turns, a compaction marker, two markers, a marker whose `keep_from_seq` points before or after the kept range, a seq gap, tool and approval parts, a message over the old limit, a session with a moved or imported transcript, a session restored from an old backup). An untrusted workspace chat reaches only the coding engine: a test shows the chat prompt builder, search, summary and memory judge cannot read part rows. The test builds the prompt from both tables and compares bytes. A stale-copy proof: drop the newest row from the copy, show the compare reads not equal, the reader falls back to `coding_messages`, counts it, and the prompt stays byte-identical. A copy that is ahead or different also falls back (C15).

**Reader 9, the startup settle.** `settleSessionsAtStartup` finds busy sessions, dismisses pending approvals with a replace, and appends one "stopped, restarted" line. The failed-session branch already reads the newest error from the copy (reader 7); the busy branch still lists `coding_messages`. It stayed because it is a write driven by a read: on a stale copy it could dismiss the wrong approval or skip one, and the damage is written to the data.

Plan: it stays on `coding_messages` through steps C and D, because both tables are written in one transaction there and a compare gate on a write would add a failure mode, not safety. In step E it reads the copy, which is then the only store: no actor, every session including a demoted owner's, one transaction (dismiss the approvals and add the stopped line), idempotent. A repair is the backfill job, never the settle.

Risk: a stale read writes wrong data. Proof: the settle gives the same result as the old path on every shape; a crash-after-first-write run; a second run changes nothing.

## 2. The sequence

Each step has its own default, proof and rollback. Order is fixed; a step never starts before the previous one has run a full release with zero divergence counters (C12).

**Step A. Reader switch finished, dev only.** Readers 1 to 7 on the copy behind `coding.read_from_parts`, dev hub ON for one full release. Proof: real run on a copy of a dev database, bytes and stream frames identical off and on, tamper row falls back with a counted line, admin 404, demoted 403. Rollback: flag OFF. No new brief beyond the existing owner-told rule.

**Step B. Permanent compare and periodic sweep.** A cheap sweep (count and checksum per session, ids and counts only) feeds the existing status mechanism, no new banner or poller. The compare is whole-session and never removed. Proof: zero divergence for a full release; a tampered row shows in Status. Rollback: sweep off.

Steps C to E wait for the conditions below to be in this note and re-read by the architect.

**Step C. Parts-first write, in one transaction, behind its own key (key 2).** Sequence allocation, the parts row, and the derived `coding_messages` row are one SQLite transaction with the same id, seq, role, created time, clock stamp and the same stored parts text (one serialization written to both). Both rows or neither. A failed transaction is loud: the message is not recorded, a counts-only error is logged and the existing turn failure path shows it. The copy wins; `coding_messages` is only derived, so approvals, answers and Retry still find their ids there. One seq allocator in one place; a test that two concurrent appends never share a seq. Preconditions, each proven before key 2 can be ON anywhere:
- **Placement.** Every session has its chat and turn row at write time, created in the same transaction by the helper the import already uses. A session with no allowed chat (owner demoted, teen, child, deleted chat) keeps its messages in a chat row marked deleted or untrusted that the read gate refuses, or stays on the old order and is counted. `unplaced` is 0 on a copy of a dev database and on a copy of the household data before any ON.
- **Size.** The `tooLarge` skip is removed first: a deterministic cap at write time, applied identically to both tables (as the text cap already works), or a higher limit with measured cost. No message ever lives in one table only.
- **Erasure and purge first.** Today the purge removes part rows through a subquery on `coding_messages`, so a part row can survive when its message row is gone. A fix lands before step C: both tables are deleted by explicit predicate on the parts table (turn id prefix and person via turn and chat). Tests, red first: a part row whose message row is gone is purged; person erasure with a tombstoned chat, a detached workspace chat and deletion not following the chat; after each, a scan of every table shows no row for the person or session.
Proof: a fault in either insert leaves neither row; the backfill job repairs; real run on a copy with the compare EQUAL. Rollback: key 2 back to the old order; safe because both tables are complete by construction; the compare stays.

**Step D. Readers 8 and 9 prepared, reader 8 moves (key 3).** Key 3 is separate from `coding.read_from_parts`, rolled back on its own, and needs keys 1 and 2 ON (any other combination is tested as OFF). Reader 8 only; reader 9 does not move (section 1). Proof as in section 1. Rollback: key 3 OFF.

**Step E. Household ON, then guarded deletion.** Each household ON (keys 1, 2, 3, the drop) first tells the owner; the session that flips the key records who, when and the counters (divergence, fallback, failed, `tooLarge`, `unplaced`, statements, wire and list numbers) in the private run notes. Dev ON comes first for each key for one full release: the first live ship that contains the change plus one more ship with counters at zero, with sha and date recorded. Then the drop, alone:
1. The drop migration refuses to run while any session has `coding_messages` not matched by parts, and the converter runs first in the same release, tested on a migrate-forward of a restored old backup, including one taken before migration 0293.
2. A verified `VACUUM INTO` archive of the pre-drop database, encrypted with the backup key, inside the home, with a written expiry at the end of two releases. An erased person is handled on restore by re-applying the erasure, or by deleting the archive at expiry; the privacy page says so.
3. The migration is its own release, with the schema-version fixture and journal in the same brief.
4. A whole-database compare EQUAL in the same release window. No owner acceptance of any lost message: unplaced messages are placed or exported to the owner.
5. The owner's yes states that rollback after the drop is restore only.
Then reader 9 reads the copy, the second delete goes (same erasure tests on the single table), and rows 10 and 11 follow: import and move write the copy directly, backups hold the transcript once.
Rollback: restore only.

## 3. What a person sees

Steps A to D: nothing. Pages, answers, Retry and the model's replies are byte-identical; the proofs exist to keep it so. Places it could show: a slower list or stream (wire about 2x, list about 1.2x with the batched gate, both measured), a card or Retry that disagrees with a stale copy (the fallback prevents it), a different model reply after step D (the byte test prevents it). Step E: nothing, unless a restore of an old backup runs the converter, which shows its normal restore status line.

## 4. Proofs before any flag is ON anywhere

0. Every step is a risky-surface brief: full `check.sh` under the lock or a named override with a medium code review, plus an independent read-only review. Step C also touches the trash and person-lifecycle files.
1. A real run on a copy of a dev database: compare EQUAL on every session, `coding_messages` checksum unchanged, a second run changes nothing.
2. Tests that fail first, including the stale-copy and copy-ahead cases.
3. An independent read-only review, plus a medium code review or the full gate under the lock for risky files (C18).
4. Statement and cost numbers measured on a copy: statements flat at 3, 30 and 60 sessions, wire about 2x, list about 1.2x with the batched gate, median of 20 runs. A number above these blocks the flip until explained.
5. The owner is told before any live ON, with the counters recorded. For key 3 (`coding.read_parts_internal`) the tell is plain: the model reads the coding transcript from the new copy, falls back to the old table by itself on any doubt, it can be turned off at any time, and the hub log lists each fallback (counts only). The setting's own help text says the same.

## 5. Not in scope

No change to rules, the redirect, the Code list view (CODE-09), approval or card design, retry behavior, or the model prompt text. No new table, banner or poller. No deletion before step E. No live ON in this note.

## 6. Risks and answers

- **Where to put the write-order key.** Recommended: its own key (key 2), default old order; key 3 for reader 8 is separate again.
- **Reader 8 before or after the write inversion.** Recommended: after (step D). Reader 9 moves only in step E.
- **A part over the limit (`tooLarge`).** Recommended: a deterministic cap on both tables before step C; no acceptance of loss.
- **How long a step soaks.** Recommended: one full release with zero divergence counters, no shorter.
- **Old backups after the drop.** Recommended: keep the backfill in the restore path; test it on a real old backup copy before the drop.
- **Open questions left.** None.

## Added 2026-12-27: change journal, command ids, uncopied report

- `coding_change_journal` holds one row per changed message (ids only), written by two triggers on `coding_messages` in the message's own transaction. The stream replays from it when a client sends `since`. Step E must move both triggers to `conversation_turn_parts` before `coding_messages` is dropped.
- `coding_commands` holds the `X-Command-Id` of each `/api/code` command for a week, so a resend answers the same and runs nothing again.
- The sweep reports messages the copy does not hold (unplaced or too large) in Repairs. The drop waits until that row is clear.
