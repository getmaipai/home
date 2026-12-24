---
title: "Ship a Linux x64 robot bundle in the Home pin, after one real Linux test"
type: decision
audience: developer
status: proposed
date: 2026-12-24
---
Summary: Home's pin carries only the Mac bundle, so a Linux hub says the robot app is unsupported. Build a Linux x64 bundle in the next StackChan release, but add it to the pin only after one pairing works on a real Linux hub. Skip Linux arm64.

## Context

- Home picks the asset by `process.platform` and `process.arch` (`platformKey()` in `backend/src/lib/botRelease.ts`). The pin file `botReleasePin.json` lists one asset, `darwin-arm64` (about 118 MB). Any other key fails with "The pinned robot app does not support linux-x64."
- The only blocker is the release side. `scripts/build-hub-bundle.sh` in the StackChan repo takes a platform name, but only the Mac build exists, because `host/uv.lock` resolves for macOS.
- Home's own code is already platform-neutral: the pin schema, the download check, the extraction path and the sidecar launch. It calls `lsof` and `ps`, which Linux hubs have.
- The program's compiled packages (numpy, scipy, onnxruntime, av, aiohttp) all publish Linux x64 wheels. Nothing needs a compiler.

## Decision

1. Add `linux-x64` to the release matrix: a multi-platform lock (`tool.uv.environments`), a second standalone Python pin and a second bundle, signed in the same `SHA256SUMS` list.
2. Do not add it to Home's pin until a Linux hub has paired a unit and held a spoken turn with that exact bundle. The test is the gate, not the build.
3. Build no `linux-arm64` bundle until someone runs a hub on one.

## Consequences

- Cost: one more 110 to 120 MB asset per release, a longer release run, and a Linux machine for the pairing test. The release signing steps do not change.
- Until the test passes, the message stays as it is and tells the owner what to do: run Home on a Mac.
- Risk: the program's audio and USB paths were only exercised on a Mac. The Linux test covers them before any user sees the option.

## Alternatives we turned down

- Ship the bundle untested. A bundle that downloads and then fails to pair is worse than a clear "unsupported".
- Run the program from source on Linux. It needs a build toolchain and a matching Python on every hub, which breaks the one-click install.
- Wait with no plan. The work is small and the blocker is a lock file, so it is cheaper to schedule than to keep explaining.

## Where to read more

- `backend/src/lib/botRelease.ts`, `backend/src/lib/botReleasePin.json`
- StackChan `docs/dev/release.md`, the "Home assets" section
