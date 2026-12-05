# Max film shot anchoring result

Observed 2026-12-05: a Max film with first-shot anchoring enabled failed in Stack's `ltx25_worker.py` because `anchor_to_shot_1` arrived without `anchor_image_path`.

## Cause

The Stack video generation route accepted `anchor_to_shot_1` but converted only that boolean into the queued clip. `video/jobs.ts` forwarded only the boolean to `videoGen`, and `buildWorkerRequest` emitted only `anchor_to_shot_1`; the worker never received the picture path. This is the direct cause of the live error.

Home also selected the first shot marked `keep_context` as the anchor. When shot 1 itself was marked, it could therefore send the flag on shot 1, and otherwise a later shot could become its own anchor. Home now leaves shot 1 unanchored and uses shot 1's saved still for every later shot.

## Fixes and commits

- Stack validates the supplied local anchor image path and carries it through the route, queued clip and LTX worker request with the anchor flag. Commit: `e5e8382da309727f8e58237dd6163542dee1d994` (`videoGen.ts: forward Max shot anchor image path`).
- Home anchors later film shots to shot 1 and never marks shot 1 as anchored. Commit: `143d1f2a287308067e2631f5d371e7a65f563774` (`run.ts: anchor later film shots to shot one`).

## Verification

- Stack regression test: demonstrated failing first when the worker request omitted `anchor_image_path`, then passed after the fix.
- Stack `bun run lint`: passed.
- Stack `bash scripts/wt.sh check`: passed; 260 selected backend tests passed, 4 skipped.
- Home changed-file tests: passed (11 test files); Home backend `tsc --noEmit`: passed.
- Home `bash scripts/verify.sh code`: the first attempt found a stale generated code map, which was regenerated; the second attempt stopped at the preflight PII scan after the gate exceeded its 8 GB memory limit (9.2 GB peak). No renders were run.
