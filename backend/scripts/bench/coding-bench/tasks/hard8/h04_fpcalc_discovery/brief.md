# Song naming: find the fpcalc tool and offer to install it

## What and why

Song naming needs `fpcalc` (Chromaprint). Today Home only looks for it on the PATH and, when it is missing, says "Song naming needs Chromaprint, which is not installed on this computer yet." That is unhelpful: people do not know the word Chromaprint, and the Stack can now install the tool as an engine. Home should find it in the places it may live and offer it in the install wizard and under Settings, AI and models.

## Behaviour to reach

- A new lookup, `findFpcalc`, returns where the binary is, or null. It looks in this order: the PATH plus the usual Homebrew folders, then the Stack's engines folder under its data directory (`engines/fpcalc/<version>/fpcalc`, newest version first), then the explicit `MAIPAI_FPCALC_PATH` override. The tests show its exact arguments.
- A `MAIPAI_FPCALC_PATH_ONLY` environment switch limits the lookup to the PATH, so a test can prove the missing case on a machine that has the tool installed in another place.
- The song naming code uses the lookup instead of its own PATH check.
- The shipped disk plan (the install wizard's list, every machine size) has an optional, recommended, selectable row `fpcalc`, labelled "Song naming tool (chromaprint)", about 1.3 MB to download, selected by default. When the wizard's install step runs with that row selected, Home asks the Stack to install the component, the same way it already does for ffmpeg.
- When the tool is missing, the readiness line says: "The song naming tool is not installed. Install it under Settings, AI and models." (the health answer carries the same line).

## Files most likely involved

- `backend/src/lib/fpcalcPath.ts` (new)
- `backend/src/lib/diskPlan.ts`
- `backend/src/lib/installActions.ts`
- `backend/src/lib/music/identifyAudio.ts`
- `backend/src/lib/music/identifyCore.ts`

## Make this pass

```
cd backend && bun test ./src/lib/fpcalcPath.test.ts tests/identifyCore.test.ts tests/identifyRoute.test.ts
```

The leading `./` on the first path matters: the backend's test config only scans `tests/`, so a file under `src/` needs an explicit path. Do not edit the test files.
