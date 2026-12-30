# The core boundary

The core is what signs a person in and says what they may do. A test holds it under 100 files so a second team can read and extend the hub without reading all of it.

## What is core

- Accounts, sessions, passkeys and device tokens
- People, roles, grants and age bands
- The settings store
- Database access, migrations and the data folders

## What is not core

Media, voice, companions, packages, chat tools, the chat turn, memory, notifications, search and the engine link. These may import the core. The core does not import them.

## The import rule

1. A core file does not statically import a feature file.
2. A type may be shared: `import type` is erased and does not count.
3. A small rule both sides need lives in its own file with few imports (`lib/filter/surfaceActor.ts`, `lib/retrieval/searchAudience.ts`, `lib/tailscaleRequest.ts`, `lib/memoryQuietWindow.ts`). The feature file may re-export it.
4. When the core must call a feature at run time, it loads it inside the function with `require`, with a comment that says why. Do this only when a move will not work.
5. Settings declarations for features are loaded on the first read of the registry, through `settings/declaredKeys.ts`, not imported by the core.

## The count

`backend/tests/coreBoundary.test.ts` walks every static import from `backend/src/middleware/auth.ts`.

| | Files |
|---|---|
| Before (2026-12-29) | 344 |
| Now | 98 |
| Ceiling in the test | 98 |

```bash
cd backend
```

```bash
bun test tests/coreBoundary.test.ts
```

When it fails it prints, for every file, the chain of imports that brought it in. Cut the chain, or move the small piece the core needs into its own file. Lower the ceiling when the count drops. Do not raise it without writing the reason here.

## Limits

The count measures static imports only. A `require` inside a function still loads the file when that function runs, so it keeps the core readable but does not make it run alone.
