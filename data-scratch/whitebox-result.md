# Row F39: white-model blocking scenes

Implemented a deterministic, model-neutral white-box guide in `backend/src/lib/films/whiteboxScene.ts`. Film shot planning now accepts optional camera position, subject box, depth layers and horizon height fields, and `fillSceneFields` derives a short `blocking` line when those values are present. Still and clip prompts include that line when present.

Validation:
- `bun test ./src/lib/films/whiteboxScene.test.ts` — 2 passed.
- `bash scripts/test-changed.sh` — PASS, 22 test files.
- `bunx tsc --noEmit` in `backend/` — clean.
- Required whitebox ledger grep — match found.
