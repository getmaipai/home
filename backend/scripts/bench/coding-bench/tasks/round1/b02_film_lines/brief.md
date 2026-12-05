# A film shot can carry up to three lines, each by a named speaker

## What and why

A film plan shot has one optional `line` today, spoken by whoever the film has. Let a shot carry up to three `lines`, each with a named speaker (a cast character or the word Narration), and send every line, with its speaker, to the clip engine. All code that reads a shot's dialogue must go through one reader module, so there is a single place that decides who says what.

## Behaviour to reach

- The plan schema accepts `lines` of `{ speaker, text }`, at most 3 per shot (export `MAX_LINES_PER_SHOT` as 3). It refuses: four lines, a shot that has both `line` and `lines`, a speaker that is neither a cast name nor Narration, a text longer than 160 characters, and a cast entry that is itself named Narration. The old single `line` form still works. A faceless film plan has no lines.
- The reveal hold-back (a cast entry marked reveal-last) also removes that entry's name from `lines`, not only from `line`.
- A new module `backend/src/lib/films/lines.ts` exports `shotLines(plan, shot)` and `shotText(plan, shot)`. `lines` win, each text is trimmed, blank ones are dropped. A single old-style `line` belongs to the film's only speaker when the cast has exactly one character, otherwise to Narration. No line gives an empty list. `shotText` joins the texts with a single space.
- Every reader of a shot's dialogue uses that module: no file under `lib/films` (other than `plan.ts` and `lines.ts`), nor `media/videoCreateApp.ts`, nor `routes/mediaProductions.ts`, may contain `shot.line`, `planned.line` or `s.line`. A test scans the source for this.
- A two-character film made through `makeFilm`: each clip request for a shot with lines carries `dialogue` as the list of `{ speaker, text }` in order; a shot with no lines has no `dialogue` key at all.
- The rough cut's silent request (`animaticRequest`) now takes the whole plan (cast and shots) instead of only shots; captions and the 200 character cut behave as before. `roughCutRequest` also takes the plan first.
- The planner prompt (`FILM_PLAN_PROMPT`) carries the new rules: it must contain the phrases "at most that character speaks" and "Never name a cast entry Narration", and no longer contain "At most one character".

The five test files hold the exact strings and fixtures. Read them first.

## Files that may be edited

- `backend/src/lib/films/background.ts`
- `backend/src/lib/films/engines.ts`
- `backend/src/lib/films/lines.ts` (new)
- `backend/src/lib/films/plan.ts`
- `backend/src/lib/films/repair.ts`
- `backend/src/lib/films/roughCut.ts`
- `backend/src/lib/films/run.ts`
- `backend/src/lib/films/storyboardRows.ts`
- `backend/src/lib/films/verifyFinished.ts`
- `backend/src/lib/films/voicedRows.ts`

## Make this pass

```
cd backend && bun test tests/filmEngines.test.ts tests/filmLines.test.ts tests/filmLinesReader.test.ts tests/filmPlan.test.ts tests/filmRoughCut.test.ts
```

Do not edit the test files. Do not commit. Do not run any git command.
