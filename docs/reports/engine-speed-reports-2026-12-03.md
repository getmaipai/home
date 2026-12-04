# Published speed reports: Qwen3.8 Flash-Next (177B MoE) and 27B on Apple Max chips, 2026-12-03

Prose research only. Tags: [measured] numbers shown with method, [vendor] the engine or model maker's own page, [secondary] anecdote or relay. Nothing averaged. "Ours" = about 81 tok/s on the 177B, M5 Max 128 GB.

**Exact match (abliterated IQ4_XS plus disk n-gram table, Mac): none found.** Nearest is a non-abliterated IQ4_XS at 36 tok/s (row 8). Abliterated Flash-Next GGUF cards list no Mac numbers.

## Flash-Next

| # | Chip, RAM | Engine, quant, draft | Context, prompt | Numbers (tok/s) | Tag |
|---|---|---|---|---|---|
| 1 | M5 Max, 128 | MTPLX 2.11.3, 4-bit dynamic + 8-bit attention, MTP depth 3, fans max, temp 1 | 18,539 prompt (18,364 cached) | 125.8 decode; 9k: 79.3; 109k: 61.8; 200k: 50.3 warm | [vendor] |
| 2 | M5 Max, 128 | MTPLX 2.12.0, same quant, MTP, n-gram table streamed from SSD | 4,061 / 65,502 prompt | 74.1 decode, 1,453 prefill, TTFT 2.88 s / 63.5, 1,094, 60.1 s | [vendor] |
| 3 | M5 Max, 128 | MTPLX 2.10.0, MTP vs plain | coding task | 73.5 MTP vs 43.8 plain | [vendor] |
| 4 | M5 Max | MTPLX vs mlx-serve, depth 3, temp 1 | short / about 16K | MTPLX 102.0 / 90.9 (mlx-serve 92.5 / 82.4) | [secondary] |
| 5 | M5 Max 40c, 128 | oMLX 0.7.0rc1, oQ4e-mtp, MTP on | 1k, 4k, 16k, 32k, 64k, 128k | decode 76.2, 78.8, 74.2, 49.9, 66.7, 68.6; prefill 1,004 to 1,757; 4 streams 145 total | [measured] |
| 6 | M5 Max 40c, 128 | oMLX 0.6.3, MLX 4-bit, MTP off | 128k | 21.5 decode, 399 prefill, TTFT 328 s | [measured] |
| 7 | M4 Max, 128 | MLX pack 4-bit experts/8-bit rest, table mmapped (~45 GB, not resident), temp 0 | 2.6K prompt, median of 4-5 | 90.07 MTP; 45.01 MTP off; llama.cpp UD-Q3_K_XL 27.33 | [measured] |
| 8 | M5 Max, 64 | llama.cpp (PR 27742), IQ4_XS 3.84bpw, `-fit off`, table paged from SSD, no draft | pp512, tg128 | 517.9 prefill, 36.0 decode | [vendor] |
| 9 | M5 Max, 128 | llama.cpp-tr r7, Q4_K_M mixed trit, all in RAM, `-ub 2048` | 32k ctx | n-gram+MTP about 73; n-gram only about 61; no draft 60.1; pp512 about 1,030 | [vendor] |
| 10 | M5 Pro 20c, 64 | Splash 1.4.0, GGUF Q2_0, DFlash2, table streams (512 MiB row cache) | short; 32K prefill | 95 decode, 1,312 prefill | [vendor] |
| 11 | M5 Pro, 64 | Splash 1.4.0 | not stated | 120 decode | [secondary] |
| 12 | M5 Pro 20c, 64 | patched llama.cpp, IQ2_XS, MTP+lookup, temp 1 | coding agent | 60.2 (greedy 72.6); plain 42.7 | [measured] |

Splash publishes no Max-chip Flash-Next absolute figure (M5 Max 36 GB: only +13 to 38 percent from a 12G expert store).

## Qwen3.8 27B

| # | Chip, RAM | Engine, quant, draft | Context | Numbers (tok/s) | Tag |
|---|---|---|---|---|---|
| 13 | M3 Max 40c | Splash, UD-Q4_K_M, DFlash2 | short | 92 vs llama.cpp 17 (+MTP 20) | [vendor] |
| 14 | M5 Max, 128 | MTPLX 2.12.0, Optimized Speed, MTP | 4,061 / 16,350 | 52.6 / 51.0 | [vendor] |
| 15 | M4 Max 40c, 128 | oMLX 0.6.3rc2, MLX 8-bit, DFlash2, KV 4-bit | 1k / 4k | 34.0 / 28.3 decode, 236 prefill, TTFT 4.3 s | [measured] |
| 16 | M5 Max, 128 | Splash 1.3.2 Q4 (Q8: 79); llama.cpp b10797 Q4+DFlash 53 (ours) | short | 124 | [measured] |
| 17 | M4 Max, 64 | unnamed, 4-bit | 6,000 prompt | about 15, prefill 32 s | [secondary] |
| 18 | M4 Max | three engines, DFlash2 | number-heavy | 146 to 154 vs 29 to 31 without | [secondary] |

Not usable: llmcheck's "26 tok/s" is an estimate; older MTPLX 27B rows conflict between pages.

## Closest comparable

Rows 2 and 5 (74 to 79 at 4k, same chip and RAM, MTP on). 81 is not behind them. Higher figures are row 1 (cached 18k coding request) and row 7 (temp 0, M4 Max, short prompt).

## Three plausible causes of a gap

1. **Draft or MTP acceptance and prompt type.** Plain decode is 43.8 (row 3), 45 (row 7), 60 (row 9); MTP adds 1.2x to 2x, depending on content. Row 1 is a cached coding request, while the same engine gives 74 on a fresh 4k prompt (row 2). Row 7 is temp 0, rows 1 to 3 temp 1. Unsloth's discussion title says GGUF gives up the MTP head on Apple Silicon, and MTPLX cannot attach MTP to an arbitrary trunk, so an abliterated IQ4_XS likely drafts with DFlash2 or n-gram only.
2. **Quant and engine, not table location.** Plain decode spans 36 (IQ4_XS, row 8) to 62 (row 9) on M5 Max. MLX dynamic 4-bit with 8-bit attention (rows 1 to 5) differs from IQ4_XS. Table location is weak evidence: about 3 MB/s random reads (row 8), mmapped and non-resident (row 7), SSD-streamed since MTPLX 2.12.0 yet 74 (row 2). It hurts only under memory pressure or a low wired limit (row 8 needs `iogpu.wired_limit_mb`; row 6 reads 21.5 at a 108 GB footprint).
3. **Test conditions.** MTPLX pins fans at maximum on every row; no row states power mode. Decode falls with context (row 1: 79, 62, 50 at 9k, 109k, 200k), and row 5 dips to 49.9 at 32k. Prefill chunking differs by chip (4,096 on M5, 2,048 elsewhere). Batching lifts totals (row 5: 145 at 4 streams) but not single-stream speed.

Compare ours only at equal prompt size, temperature, cache state and draft setting.

## Sources

1, 2, 3: https://mtplx.com/models/qwen3.8-flash-next/ and https://mtplx.com/benchmarks/
4: https://mtplx.com/models/qwen3.8-flash-next/ (quotes mlx-serve docs)
5: https://omlx.ai/benchmarks/performance/zzelckcf
6: https://omlx.ai/benchmarks/performance/4577md5l
7: https://huggingface.co/unsloth/Qwen3.8-Flash-Next-GGUF/discussions/50
8: https://huggingface.co/AtomicChat/Qwen3.8-Flash-Next-GGUF and https://atomic.chat/blog/guides/how-to-run-qwen-3-8-flash-next-locally
9: https://huggingface.co/Ternii/Qwen3.8-Flash-Next-TR2.31-G-GGUF
10: https://newreleases.io/project/github/incoai/splash/release/1.4.0 and https://raw.githubusercontent.com/incoai/splash/main/README.md
11: https://www.besthub.dev/articles/splash-1-4-0-120-tok-s-on-64gb-m5-pro-3x-faster-than-ollama-28d0d7771582
12: https://github.com/arnavprabhu/qwen3.8-flash-next-recipe
13: https://raw.githubusercontent.com/incoai/splash/main/README.md
14: https://mtplx.com/benchmarks/
15: https://omlx.ai/benchmarks/performance/xdk5d3uj
16: repo docs/BACKLOG.md, CODE-BENCH-01
17, 18: https://vramcalculator.com/qwen3-8-27b-speed/
