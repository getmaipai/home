# Find replay bench

Run `cd backend && bun scripts/bench/find-replay.ts <folder>` on saved sweep folders. Each room folder contains JPEG frames, `sweep.json` pose rows, `truth.json` target bearings, and optional `room.json` with `{"split":"tune"}` or `{"split":"score"}`. Missing split metadata defaults to score. The bench feeds the nearest saved frame to the real find recognition path and reports each split separately. `--self-test` creates and removes a small synthetic sweep and checks a stub detector result.
