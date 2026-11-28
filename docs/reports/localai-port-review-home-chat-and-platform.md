# LocalAI port review: Home chat and platform

## Summary

Reviewed the requested commits and their related fixups, rules, backlog rows, implementation, and adjacent tests.
Verified defects: one medium credential-retention gap, one medium package-install crash-recovery gap, and one medium bench scoring false negative.
CHAT-RESUME-02 still has a documented conversation-creation gap; voice and package journal work remain partial by their row text.

## Defects

### MEDIUM

- **HE-1** - commit `0e8048017d287131e7dfed6691bd4b8850ed5c0f`; [backend/src/lib/turnMachine/turnNext.ts](/Users/jessetorres/Developer/github.com/getmaipai/wt/home-calm-badger-lai-review-e/backend/src/lib/turnMachine/turnNext.ts:624), [backend/src/lib/conversationHistory.ts](/Users/jessetorres/Developer/github.com/getmaipai/wt/home-calm-badger-lai-review-e/backend/src/lib/conversationHistory.ts:489). A credential-bearing ordinary turn is inserted before safety classification. If the process crashes before `logTurn()` finalizes it, the boot sweep marks it failed but leaves the provisional span-redacted text. Credential policy in `logTurn()` replaces the whole user message with `CREDENTIAL_REDACTION` only after it recognizes a credential turn. Proposed fix: make the provisional row credential-safe by applying the credential-turn detector before insertion, or store the safe marker until classification completes. Failing test: submit a message containing a recognized credential, hold the model open, assert the provisional row does not contain the credential, run `failInterruptedTurns()`, and assert the failed row remains marker-only.

- **HE-2** - commit `168c314863a90d4f3ea8a6a85ca713dcb1caf9c5`; [backend/src/lib/store.ts](/Users/jessetorres/Developer/github.com/getmaipai/wt/home-calm-badger-lai-review-e/backend/src/lib/store.ts:348). After the package DB row is switched to the new version, the journal is marked committed and removed before the old process is killed and the new install is smoke-checked. A crash after journal removal but before/during smoke leaves the new package active with no recovery record; boot cannot distinguish an unverified or failed swap from a completed install. Proposed fix: keep a journal state through process invalidation and smoke, and on boot either finish the check or restore the previous active version and flag repair. Failing test: inject a crash after DB activation but before `runSmoke`, restart recovery, and assert the prior version is restored or the new version is explicitly flagged rather than silently accepted.

- **HE-3** - commit `018e2762085f5169139157d289e1c2c8a138a439`; [backend/src/lib/bench/browserBench.ts](/Users/jessetorres/Developer/github.com/getmaipai/wt/home-calm-badger-lai-review-e/backend/src/lib/bench/browserBench.ts:46), fixture `backend/tests/fixtures/browserBench/tasks.json`. The not-found task requires the literal phrase `does not say`. A correct answer such as “The page does not state the caretaker’s favorite color” fails despite conveying the right result, so the bench can report a false model failure. Proposed fix: score the expected semantic outcome with accepted alternatives or a dedicated `not_found` expectation. Failing test: score “The page doesn’t state the caretaker’s favorite color” for the not-found task and require a pass while still rejecting an invented color.

## Unwired or dead

- `backend/src/lib/installJournal.ts` exports generic journal helpers, but the production path uses `beginInstall`, `markInstallStep`, and `recoverInterruptedInstalls`; standalone `decideRecovery`, `readOpenJournals`, and `finishInstall` are helper-level exports rather than production entry points. The recovery helper is wired from `store.ts` and boot; no dead production behavior verified.
- `BROWSER-BENCH-01` is intentionally a reading harness only. It sends extracted page text to a model, not through a browser engine, and no engine connector is wired; backlog status accurately says Skyvern and Browser Use remain unevaluated.
- `VOICE-MACHINE-01` remains partial: the landed functions cover barge-in and early-start decisions, while mic capture, sockets, speculation timing/effects, modes, idle close, and `listenGeneration` remain in the hook, as the row states.
- `isAdultBand` is used in `toolAudit.ts`, `toolBrake.ts`, and `inbound/decide.ts`. The function is not dead. The `inbound/decide.ts` caller is deliberately not connected to a transport, per its open backlog row.

## Rows whose status is untrue

- **CHAT-RESUME-02** - the row is checked done, but its last note says one restart left a conversation without a turn row and identifies the gap between conversation creation and turn insertion as still unprotected. The broader restart path works after the provisional insert; the row’s claim that every ordinary turn is retained from start is not true for a crash in that interval. The later real-run check records this limitation; keep the row open until conversation creation and turn insertion are atomic or otherwise recovered.
- **TURN-WATERFALL-01** - row says per-turn timelines contain no turn or person id beside timings. The endpoint returns timing numbers without ids, but the implementation reads IDs from rows and calls `findVoiceTiming(row.id)` / builds a voice map keyed by turn id internally. These IDs are not returned or newly stored beside timings. No user-visible privacy violation verified; the row’s absolute wording is broader than the implementation.

No verified defect found in CHAT-PRELOAD-01 or the age-helper refactor `dfddb3f07b4c7df63cc3f04d8b5c807c42b7f83c`; the hover test path is wired, and the helper returns true only for the exact adult band. `09038452a` and `6cf10d406` are backlog checkbox commits, not implementation changes. `c711d5028` is also a backlog status commit; the actual voice changes are `af73d8a6c` and `a6ca95f58`.
