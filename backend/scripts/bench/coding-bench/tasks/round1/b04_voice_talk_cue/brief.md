# Remove "Talk before I finish" completely

## What and why

Voice used to have a feature that played a short pre-recorded cue before the real answer when it guessed the person had finished speaking, with two settings (`voice.talk_over` and `voice.talk_over_window_ms`). The feature is retired. Remove its settings and logic, keep the one piece that other code still needs (deciding whether a partial transcript looks like a finished sentence), and clean out the stored values.

## Behaviour to reach

- A new database migration, `0203_retire_talk_over`, deletes the two stored settings rows (keys `voice.talk_over` and `voice.talk_over_window_ms`) from `settings_values` and nothing else. Other voice settings stay. Add it to the migrations journal after `0202_saved_templates`, using the next index. The statement is one DELETE.
- The settings registry no longer contains those two keys.
- `backend/src/lib/turnEnd.ts` no longer has the talk-over level types, thresholds for gentle and natural, the step-down and fires-at helpers, or the acknowledgement clip pool. It keeps `isFinishedSentence(text)` (finished question, a complete sentence with an ending, versus a dangling or very short phrase) and the unfinished-below threshold and sentence-end commit seconds, and exports `scoreEdgePartial(text)` which returns a score with an `unfinished` flag: a fragment like "What is a good name for a." is unfinished, a full question is not.
- Everything that used the removed feature stops using it: the talk-over module and its bench script, the quick reaction and filler code that played the cue, the cue's wiring in the speech-to-text session, the turn route, and the frontend voice session, speech scheduler and chat page. The generated setting copy no longer lists the two settings. Nothing should still import a removed name.

Read the three test files in the test command first; they are small. The other listed test files use the same retirement and must still pass after your change.

## Files that may be edited

Backend: `backend/scripts/bench/talk-over.ts`, `backend/src/db/migrations/0203_retire_talk_over.sql` (new), `backend/src/db/migrations/meta/_journal.json`, `backend/src/lib/fillerEvents.ts`, `backend/src/lib/quickReaction.ts`, `backend/src/lib/replyVariation.ts`, `backend/src/lib/sttSession.ts`, `backend/src/lib/talkOver.ts`, `backend/src/lib/turnEnd.ts`, `backend/src/lib/voiceTiming.ts`, `backend/src/routes/stt.ts`, `backend/src/routes/turn.ts`, `backend/src/settings/voiceKeys.ts`.

Frontend: `frontend/src/apps/chat/chatModelAdapter.ts`, `frontend/src/apps/chat/liveVoiceSession.tsx`, `frontend/src/apps/chat/useChatVoiceTurnState.ts`, `frontend/src/lib/api.ts`, `frontend/src/lib/sentenceSpeechScheduler.ts`, `frontend/src/lib/settingCopy.generated.ts`, `frontend/src/lib/voice/ackClip.ts`, `frontend/src/lib/voice/sttContract.ts`, `frontend/src/lib/voice/talkOver.ts`, `frontend/src/shell/pages/ChatPage.tsx`.

Deleting a file that only served the retired feature is allowed.

## Make this pass

```
cd backend && bun test tests/retireTalkOverMigration.test.ts tests/talkOverRegistryAbsent.test.ts tests/turnEnd.test.ts
```

Do not edit the test files. Do not commit. Do not run any git command.
