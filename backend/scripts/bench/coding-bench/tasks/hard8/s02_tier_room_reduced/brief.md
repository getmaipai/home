# Stack: the level room for Max counts what Reduced would free

## What and why

Measured on a 128 GB machine: the tier candidates route reported a 41.5 GB room, the Max cap was that room, and an installed 61.5 GB Max video model was refused as "this computer could never hold it", while the governor would have admitted it with chat on Reduced. Home's capability table, built from the same room, said Videos Standard "No" and Max "Yes" at once. A level's room for Max should be the room as before plus what moving chat to Reduced would free.

## Behaviour to reach

- `tierRoomBytes(mode)` accepts `"resident"` (the room as it is today, the default) or `"max"`: the resident room plus what Reduced frees.
- What Reduced frees: the live ledger's saving while chat is loaded; before chat has loaded, the profile's catalogued Standard peak less its Reduced peak; never more than the room with nothing reserved. `reducedRoomBytes()` exposes it and agrees with `liveReducedFreedBytes()` when chat is loaded.
- The Max cap comes from `tierCapBytes("max", resident, reducedFreed)`, the one place that arithmetic lives. Standard and Boost keep the resident room and their cap fractions.
- The candidates route, the capabilities answer, `fitsEverForTier` and the governor's admission all size a household Max job from the Max room. A job from a dev caller is still sized from the resident room.
- With the 2026-11-15 ledger in the tests, the 61.5 GB Max video model and the large Max chat model read as fitting Max, a mid-size video model is refused at Standard with a message naming Boost or Max, and fits flags are monotonic across levels.
- A stale code comment that says Max video has no candidate is wrong and should be fixed.

The new `tierRoom.test.ts` sets up the fixtures (a 128 GB machine, chat and other residents loaded) and holds the exact figures and refusal lines. Read it first.

## Files most likely involved

- `backend/src/lib/governor.ts`
- `backend/src/lib/tiers.ts`
- `backend/src/routes/tiers.ts`
- `backend/src/routes/capabilities.ts`

## Make this pass

```
cd backend && bun test tests/governorTiers.test.ts tests/tierRoom.test.ts tests/tiers.test.ts
```

Do not edit the test files.
