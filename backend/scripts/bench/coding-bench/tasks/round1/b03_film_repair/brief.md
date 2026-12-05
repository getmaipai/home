# Bounded repair of a finished film

## What and why

After a film is cut, a check reports faults per shot (a missing line, silence, copied sound, a frozen picture, a black picture). Add a repair step that fixes what it can with a firm bound: put the cut back together first, make one new take only when the shot's own clip has the fault, never touch shots the person kept, and never loop. Plain card lines tell the person what happened.

## Behaviour to reach

- The finished-film check now also returns `faults`, a list of `{ shot_id, kind }`. A new `faultsOf(reply, shotIds)` reads the failed rows only: a missing-line row or a silent-sound row gives `no_speech` on its shot; a copied-sound row gives `copied_sound` on its shot and also on the other shot it names; a frozen-picture row gives `frozen`; a black-picture row gives `black`. Quiet-sound rows and other failures stay plain lines only. Faults sort by shot order (within a shot, copied sound before black), duplicates collapse, passing rows and shots not in the film are ignored. A checked result is `{ checked, lines, faults }`; the unchecked result stays `{ checked: false, lines: [] }`.
- `repairFinishedFilm({ actor, productionId, plan, cutId, musicFileId, faults, engines, signal })` returns `{ acted, lines, cutId, plan }`. Engines are injected (assemble, makeClip, verifyCut, verifyClip, say, retakeSpent) so tests script them.
- A fault the clip itself does not have (the clip alone verifies clean) is fixed by assembling the stored clips again once, saying "Putting the film back together.", and recording the new cut on the production after the old one. No new take is made.
- A fault the clip itself has gets exactly one new take of that shot ("take of" the first clip), saying "Fixing shot N: ..." with the fault in words. The cut is rebuilt with the new clip and checked. If it now passes, the shot is marked fixed and the line is "Shot N was made again and now passes."
- If the rebuilt cut still fails on that shot, the first take goes back into the cut, both takes are kept on the plan's repair note, the state is `failed`, no cut is added (the earlier one stays the film), and there is never a second new take.
- A new take that fails its own clip check never reaches the cut. A new take the lane gate withholds leaves the first take with the state `withheld`.
- Shots the person kept are flagged and left (state `flagged`, retries 0); skipped shots are left out entirely. A shot that already used its one retry (in the plan note, or reported by `retakeSpent`) is not made again. Running the repair again on its own result does nothing and returns `acted: false`. No faults means nothing happens.
- `repairLine(shotNumber, repair)` returns the exact card sentences for fixed, flagged, failed and withheld, as the test spells them.

The tests hold exact strings and fixtures. Read them first.

## Files that may be edited

- `backend/src/lib/films/background.ts`
- `backend/src/lib/films/engines.ts`
- `backend/src/lib/films/pageFilm.ts`
- `backend/src/lib/films/plan.ts`
- `backend/src/lib/films/repair.ts`
- `backend/src/lib/films/review.ts`
- `backend/src/lib/films/run.ts`
- `backend/src/lib/films/verifyFinished.ts`
- `backend/src/lib/media/videoCreateApp.ts`
- `backend/src/lib/videos/jobs.ts`
- `backend/src/lib/videos/tool.ts`

## Make this pass

```
cd backend && bun test tests/filmRepair.test.ts tests/filmVerify.test.ts
```

Do not edit the test files. Do not commit. Do not run any git command.
