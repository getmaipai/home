# Stack: cap the chat engine's memory and restart it safely past a ceiling

## What and why

The Stack's chat engine (Splash) runs with an automatic memory budget, equal to the whole GPU limit, and keeps one recurrent-state snapshot of about 160 MB per request that is never evicted. On the live Studio it grew from 17 GB fresh to 101 to 103 GB after some hours, the Mac went to a memory warning, and the judge and voice engines were evicted. Bound it, and let the memory watchdog restart chat before it gets that far, carefully.

## Behaviour to reach

- Chat is launched with `--max-memory <N>G` in every mode. N is the full-context need of the model (weights plus the coding draft, at the planned context) plus a headroom, default 12 GB, then bounded by the governor's margin. In coding mode the existing governor-based formula stays as it was.
- Three new settings under `stack.engines.chat.`: `max_memory_headroom_gb` (number, 4 to 64, default 12), `maintenance_restart_hours` (0 to 168, default 12, zero means off) and `memory_ceiling_factor` (1.05 to 2.0, default 1.15).
- The memory watchdog restarts chat through a new guarded restart when its resident size passes the ceiling (factor times the cap), but only when all hold: the size is over the limit on two looks at least a short time apart (one look is not enough), no request is active, the job queue is quiet, chat is idle, and a Metal compiler canary passes. A failing canary does not restart; it raises one `host-metal-fault` health item and resolves it when the canary passes again.
- Ceiling restarts are limited to one per hour and four per rolling 24 hours. A refused restart raises one `resident-memory-grew.chat` health item.
- A maintenance restart happens when chat's uptime reaches the set hours and the machine is in a quiet window, once, and never when the setting is zero.
- `restartChatForHostGuard(cause)` in the supervisor restarts chat for `"memory-ceiling"` or `"maintenance-restart"`, and chat's role state reads `loading` while the old process stops and the new one starts.

The watchdog is built with injectable pieces (a chat guard probe, the cap, the factor, the canary, quiet and idle checks, a clock) and the tests use them by name. Read the new tests first.

## Files most likely involved

- `backend/src/lib/memoryWatchdog.ts`
- `backend/src/lib/supervisor.ts`
- `backend/src/lib/jobs.ts`
- `backend/src/settings.ts`

## Make this pass

```
cd backend && bun test tests/memoryWatchdog.test.ts tests/splashChat.test.ts tests/supervisor.test.ts
```

Do not edit the test files.
