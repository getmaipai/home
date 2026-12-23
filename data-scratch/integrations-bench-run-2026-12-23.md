# Integrations tool bench run, 2026-12-23

**Result:** tool right on 19 of 24 rows (79%), tool and action right on 15 of 24 (63%). One pass, one repeat per row, on the live hub's Stack.

- **Engine:** the Stack chat role on 127.0.0.1:8770 (the live hub's engine; run once, small, 24 turns plus one warm-up, via `MAIPAI_BENCH_UPSTREAM=stack`). The Stack does not report a model id. The running chat llama-server loads `qwen3-4b-q4-k-m`, so that is the likely model (unconfirmed). No hub or model setting was changed.
- **Runner:** `backend/scripts/bench/integrations-tools-bench.ts`. Offers 20 tools: `house` (synthetic device list: garage door, two door locks, lamps, fan), all seven household tools with their real specs (gates bypassed, as for a household that linked everything), and 12 common tools (websearch, remind, timer, weather, calendar, math, convert, recall, remember, translate, news, generate_image). A fixed approximation of a written adult turn, not the gated offer path; bare user message, no system prompt. A first run offered only the gated set, so the household tools were missing; it is discarded (all 24 were misses).
- **Raw rows:** `data-scratch/integrations-bench-run.json`.

| Question | Tool | Tool+action |
|---|---|---|
| Who's at the front door | 3/3 | 3/3 |
| Delivery | 3/3 | 3/3 |
| Overnight summary | 3/3 | 0/3 |
| Garage open | 1/3 | 1/3 |
| Back door history | 1/3 | 1/3 |
| Plex | 3/3 | 3/3 |
| How full | 2/3 | 2/3 |
| Drive failing | 3/3 | 2/3 |

| Split | Tool | Tool+action |
|---|---|---|
| dev (13) | 11/13 | 9/13 |
| heldout (11) | 8/11 | 6/11 |

## Misses
- **Overnight summary (ov-01..03):** always `camera_events/events`, never `summary`. The action description or the rows need a look.
- **Garage / back door:** no call at all for "Is the garage open" (gr-01), "Nova, can you check whether the garage open right now" (gr-03), "When did the back door last open" (bd-01); "Has anyone used the back door since breakfast" went to `camera_events/who` (bd-03).
- **"How full is the NAS" (st-01):** no call. **"Is a drive failing" (df-01):** `storage/alerts`, not `disks`.
