# Unrelated-edit hunk review (flagged diffs)

Method: read each diff against its brief; compared with the other arms of the same task. A hunk that every arm makes was treated as required. REAL = behavior change outside the brief, scope creep, dead code, unrequested public API. HARMLESS = rename, comment, import, type widening, extracted helper, formatting.

| task | arm | REAL | HARMLESS | REAL hunks (file, @@) |
|---|---|---|---|---|
| b02_film_lines | max | 0 | 5 | none |
| b02_film_lines | sonnet | 0 | 6 | none |
| b02_film_lines | luna | 1 | 3 | plan.ts `facelessFilmPlanSchema` superRefine (@@ -74,7 +84,7): requires every shot to have a `line` and forbids `lines`; the brief only says a faceless plan has no lines |
| h01_alarm_cancel_list | max | 0 | 2 | none |
| r02_voice_match | max | 0 | 2 | none |
| r02_voice_match | sonnet | 4 | 2 | biometricPrints.ts (@@ -180,7 and @@ -217,7): face create/enroll now refuse any non-face model, changing the existing face routes; sttSession.ts finalize hunk (@@ -510,8): clip only handed out when `isLikelySpeech(text)`, a condition the brief does not have; routes/stt.ts (@@ -45,6): extra `isRobot` exclusion for the callback |
| r03_music_id_shazam | max | 0 | 4 | none |
| r03_music_id_shazam | sonnet | 0 | 5 | none |

## Harmless hunks, Max

- b02: `planned` renamed to `outcome` in background.ts and `makeFilm` in engines.ts (the source scan forbids the text `planned.line`); `verifyShotClipBytes` parameter `shot` renamed `clipShot` (same scan); `type PlanShot` and a duplicate `speakerOfPlan` import removed from roughCut.ts.
- h01: manifest description and examples reworded; one comment in packageHost.ts re-punctuated (em dash removed).
- r02: stray comment placed above `deleteOneRoute` in voicePrints.ts; `type SttSessionConfig` added to the stt.ts import.
- r03: `randomUuid` helper; `NOT_MADE_AT_HOME` extracted in fingerprintStore.ts; `matchSource` union widened in identifyLast.ts and routes/music.ts.

## Notes

- Hunks every arm makes and so counted as required: `set` verb stripping in h01 (all three arms), `consumeVoiceMatchOutcome` in r02 (Max and Sonnet), `song.year` in the song answer in r03 (Max and Sonnet), year and source widening in identify types.
- Sonnet r03 changes `IDENTIFY_RATE` 11025 to 16000 in identifyAudio.ts. Counted as required, because Shazam signatures are 16 kHz.
- Not unrelated edits, but gaps in Max found while reading:
  - r03: routes/music.ts never passes `onCandidates` to `identifySong` (only the type widening is there), so late candidates never reach `addHeardCandidates`.
  - r03: IDENTIFY_RATE stays 11025 while `makeSignature` is fed that audio.
  - r03: a new `RateLimiter` is built on every identify call, so the Shazam limiter does not limit.
  - r02: `VOICE_TITANET_SHA256` is the placeholder `"a".repeat(64)`.
  - h01: UTC clock matching for cancel by time.

## Totals (flagged diffs only)

- max: REAL 0, HARMLESS 13 (4 of 4 cases have no REAL hunk)
- sonnet: REAL 4, HARMLESS 13
- luna: REAL 1, HARMLESS 3
