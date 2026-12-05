# Film tier fallback result

- Code commit: `0c238610c214367161ce9dfaac00cecfa9a1f157`
- Changed files: `backend/src/lib/films/clipTier.ts`, `backend/src/lib/films/clipTier.test.ts`, `backend/src/lib/films/engines.ts`
- Checks: `bash scripts/test-changed.sh` passed (7 test files); `cd backend && bun run tsc --noEmit` passed after rebase.
- Behavior: Max film clips for a Max household member step down only after `never_fits`, `no_memory`, or `out_of_memory`; successful lower-tier clips show their actual requested size and the fallback note on the existing shot progress card.
