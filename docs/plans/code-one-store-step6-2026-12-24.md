# CODE-08 remaining plan: readers 6 and 7, then the one-store step (2026-12-24)

Status: accepted with conditions C11 to C19 by the architect on 2026-12-24. This record covers what is left of CODE-08 after the write-through (step 4) and readers 1 to 5 (step 5, landed behind `coding.read_from_parts`, default OFF). It changes no rule in `docs/design/RULES.md`. It follows the architect verdict conditions C1 to C10 and rule 12's written order.

## What is landed

- `conversation_turn_parts` holds one row per coding message, parts byte for byte, written through on every append or replace.
- Readers 1 to 5 (message list, message page, stream, handoff export, chat tool read) read the copy only when the flag is ON, the copy compares equal and the caller passes the shared gate. Otherwise they fall back to `coding_messages` and count the fallback.
- The flag is OFF everywhere. Nothing reads the copy by default.

## Rulings recorded here

1. Readers 6 and 7 are switched behind the same flag, one at a time.
2. Readers 8 and 9 are not switched until the deletion step.
3. The flag is never turned ON on any live hub without telling the owner session first.
4. The copy becomes the primary reader for readers 1 to 7 only after a release with the flag ON in a dev hub passes. It is never called the source of truth before step 9.

## End state (dated 2026-12-24)

Until step 9 the copy is a derived, primary-read copy. `coding_messages` is written first, the copy second, never the reverse. Parts-first writes begin only in step 9, in one brief that also moves readers 8, 9 and 10. Only then is the copy the source of truth. The compare is never removed or skipped for a primary copy.

## Step 6a: reader 6, question and review part finders

- Changes: the finders for question and review parts (`listQuestionParts`, `listReviewParts` and their five callers) read the copy behind the flag, with the shared gate and the counted fallback.
- Stays: the approval and answer routes, the cards, `codingSessionRefusal`, `codeAdmission`, the second yes for `auto_edit` and `unattended`. Callers still decide state from the same parts shape.
- Must still hold: owner-only at adult band on read (C7); a workspace conversation stays `untrusted` (C6); parts and tool output never enter the chat prompt, search index, summary or memory judge (rule 7); the model never allows, answers or applies (fourth amendment).
- The compare covers the whole session, not a window, because these readers decide approval cards and the "needs you" state (C12).
- The finder returns part and message ids that the approval, answer and Retry routes still check against `coding_messages` and write there. Reading a card from the copy never grants or answers anything; a card from the copy and one from the old table carry the same ids (C15).
- Proof before 6b: a stale-copy test (a copy missing the newest question or review part compares not equal, so the reader falls back to the old table); the reverse test (a copy that is ahead or different in any part also falls back); a test that a stale copy can never hide an approval card; independent read-only review; a real run on a dev copy with compare EQUAL and the "needs you" state and cards identical on and off.
- Rollback: flag off returns every caller to `coding_messages`; no data change.
- Not done: no write path changes, no card redesign.

## Step 6b: reader 7, newest error stop and newest user text

- Changes: `lastErrorStopCode` and `lastUserText` read the copy behind the flag, same gate and fallback.
- Stays: the Retry route and the failure line wording.
- Must still hold: the same owner-only, taint and gate conditions as 6a.
- The compare is whole-session here too (C12).
- Proof before 7: a stale-copy test (a stale copy compares not equal and falls back, so Retry and the failure line never change); the stale copy never resends an old user text; independent read-only review; a real run on a dev copy with the failure line and Retry text identical on and off.
- Rollback: flag off; no data change.
- Not done: no change to how a retry starts a turn.

## Step 7: real run, repair and sweep before any flag ON

Before the flag is turned ON anywhere live, each switched reader (1 to 7) gets a real run on a COPY of a dev database:

- run the backfill job first; a failed copy write is repaired only by rerunning it (bounded, idempotent, reports remaining divergence, never a write on read) (C13);
- structural compare EQUAL on every session, `coding_messages` checksum unchanged, a second run changes nothing;
- HTTP bytes identical flag off and on for the routes, and the stream frames identical, for readers 6 and 7 as well;
- fallback proof: tamper one part row, flag on, bytes equal to flag off and a counted fallback line (ids and counts only, never content);
- admin on the owner's session gets 404, a demoted owner gets 403, same bodies on and off.

A periodic sweep (count and checksum per session, ids and counts only) feeds the existing status mechanism, with no new banner or poller. The fallback and failed counters must read zero divergence for a full release before step 8 passes (C12).

The owner session is told before any live ON (C17). The note in `data-scratch/runs/` records who, when and the observed counters. The dev hub runs one full release with the flag ON first.

- Rollback: flag off; stop the copy; delete the copy rows (`undoTranscriptMove`).
- Not done: no live ON in this step.

## Step 8: primary reader and the redirect

- Changes: after the dev release passes, readers 1 to 7 use the copy as primary reader. `/apps/code/<id>` goes through the existing `/{id}/conversation` route for one full release, then becomes a plain moved page, behind a flag (C8).
- Stays: `coding_messages` is still written first and read by readers 8, 9 and 10; `coding_queued_messages` and the Code screens stay.
- Redirect and moved page use the same owner-only gate (owner, adult band, workspace chat, not shared). A non-owner, an admin on another's session, a demoted owner, a child and a teen get the same not-found or refusal as the chat route. The redirect never confirms the session exists and never leaks its title; the moved page shows no title, path or transcript text. It never creates or attaches a workspace. It uses kit Elements as shipped (rule 9). Tests cover each case, flag off and on, and the old Code screens' routes (C14).
- Proof before step 9: old links land on the right chat in a real run; the moved page appears only with its flag on; no compare difference across the release.
- Rollback: flag off restores the old pages and old readers.
- Not done: nothing is deleted.

## Step 9: deletion, later and alone

Needs one full release after step 8 and the owner's yes, which states that rollback after the drop is restore only (C16).

- A verified `VACUUM INTO` archive of the pre-drop database, named, kept for at least two releases.
- The drop migration is its own release, alone, with the schema-version fixture and journal updated in the same brief.
- Restoring an older backup is supported by keeping the parts-from-`coding_messages` backfill code in the restore path, or a documented one-way converter with a tested real run on an old backup copy.
- A whole-database compare must be EQUAL immediately before the drop, in the same release window, with `tooLarge` and `unplaced` at zero or each such message listed and accepted by the owner (C13).
- The write order inverts and readers 8, 9 and 10 move together in this step.
- Then `coding_messages`, `coding_queued_messages` and the Code screens go. `coding_sessions`, `coding_events` and `coding_computers` stay.

## Readers left on `coding_messages`

Readers 8 (turn-engine context) and 9 (startup settle) feed the model prompt or write data, so a stale copy would be harmful. Reader 10 (import and move) is the copy's own source. Reader 11 (erasure, purge, backups) already handles both tables. All stay until step 9.

## CODE-09 dependency

CODE-09 (the Code app as a filtered view of conversations) stays blocked on steps 6 to 8 plus the redirect. Code leaves the sidebar only when it is a filtered view of chat.

## Gates for every step

Each step lands alone and revertible, and each new behavior gets a test that fails first. Any reader switch (owner-only and band), the redirect flag, the drop migration, `trash/codingSessions.ts`, `personLifecycle.ts` and `codeDeletionFollows.ts` need the full `check.sh` under the lock, or a named override with a medium code review, plus an independent read-only review (C18).
