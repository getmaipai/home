# Should we just use an existing project? (research, 2026-12-02)

Read-only. Tags: V vendor docs or README, S secondary, M measured here (nothing new was measured; M items come from the 2026-12-02 reports). Activity checked with the GitHub API today (stars, last push, licence). Fixed goals only: household data stays home, adult chat stays uncensored (abliterated builds), speed stays usable.

## Bottom line

No single project would have handled all of this. Nothing open spans LLMs, image, video, music and speech on one unified-memory Mac with a lease, minors gates and egress control, so the Stack's governor and the Home turn engine are justified. But we are reinventing in five narrower places, and the reported bugs cluster exactly there:

1. **The Stack translates what Splash already does natively.** Splash has server flags for a default thinking budget, default reasoning effort, idle release, memory cap and persistent cache, and its usage object reports `prefix_tokens`, `lost_state` and `reuse_end` per request (V, Splash `docs/server.md`, `docs/api.md`). The Stack rewrites `thinking_budget_tokens` while Splash reads `thinking_token_budget` (D22). Every translation layer is a drift point.
2. **We supervise several llama-server processes by hand.** llama-server router mode now loads many models from one process with an INI preset file, LRU eviction by free memory (`--models-memory-margin`), idle sleep, autoload, per-model reasoning budget, DRY, logprobs and spec types including `draft-dflash2` and `draft-mtp` (V, server README).
3. **The Phase 0 harness runner is being built from scratch.** Inspect AI (MIT, UK AISI, pushed today) already does paired runs, per-sample logs, retries, model-graded scorers and a log viewer against any OpenAI-compatible local endpoint.
4. **Prompt-cache debugging is done with our own counters** when Splash reports why a prefix was lost.
5. **Prompt optimization (I1)** can use the standalone `gepa` library rather than a hand-rolled loop.

Where we are not reinventing: the chat engine (Splash is the fastest measured option here), the lease and memory governor, sha pinning for a signed catalog, the turn engine, minors gates, and the research loop (the best-known open local deep-research agent from LangChain is archived).

## 1. Inference servers and runtimes

| Project | Activity, licence | What it manages for us | Fit | Verdict |
|---|---|---|---|---|
| **Splash** (Inco AI) | 3.1k stars, pushed today, Apache-2.0, 1.7.5 today | Auto memory and context sizing, prefix cache with SSD tier, optional persistent cache, DFlash2 draft auto-paired, batching, idle release (default 10 min), `--thinking-token-budget`, `--default-reasoning-effort`, `--thinking-end-text`, OpenAI Chat/Responses and Anthropic Messages, tool calls, strict structured output, cache diagnostics in usage, `POST /v1/memory/release`, `splash pi` and `splash opencode` launchers (V) | Runs our Huihui GGUF. One model per process (V: "separate ports allow separate servers"). No logprobs (400), no DRY/XTC, no repetition stop, tool calls not schema-validated (V) | **KEEP, and use more of it** |
| **llama.cpp llama-server** | 137k stars, pushed today, MIT, 1.1.0 on 2026-11-26 (S, Wikipedia) | Router mode: `--models-preset` INI, `--models-max`, `--models-memory-margin` LRU unload, `--sleep-idle-seconds`, `--models-autoload`; `--fit` auto memory fit; `--reasoning-budget` plus `--reasoning-budget-message`; `--cache-reuse`, slot save/restore; `--spec-type` with `draft-dflash2`, `draft-mtp`, n-gram modes; DRY; `n_probs` logprobs; `/metrics` with spec-decode counters (V) | Any GGUF including abliterated. Slower than Splash on our 35B (S and M) | **ADOPT PARTLY**: helper roles under one router |
| **oMLX** | 24k stars, pushed today, Apache-2.0 | EnginePool with LRU, TTL, pinning, `--memory-guard-gb`; per-model sampling, template kwargs, TTL and alias edited live; hot RAM plus SSD KV tiers; tool parsers; embeddings and rerank endpoints; admin API headless. Since 0.7.1 it runs Qwen3.6-35B and Qwen3.8-27B GGUFs on Splash as an external engine (V, release notes) | This is roughly our LLM supervisor, maintained by others, with Splash speed underneath. Earlier owner gate: tool-name echo (58 of 70) fixed in Stack `cf356e8` (M). Draft passthrough to Splash, abliterated GGUF import and lease coordination unverified | **WATCH, 1-hour test** |
| **Kapitsa** (Nace AI) | 935 stars, pushed today, Apache-2.0 | KFlash tree speculative decoding, SSD prefix cache with subagent reuse, OpenAI and Anthropic APIs, agent launchers incl. pi (V) | Supports Qwen3.6-35B-A3B, Qwen3.8-27B, Flash-Next 180B, Inkling 2 Mini; imports only supported-architecture GGUFs, so a Huihui abliterated 35B should import (inference, unverified). Vendor table on M5 Max: 35B 351 tok/s vs Splash 281, 27B 144 vs 116; Flash-Next tie (V). Note our own Splash measure is 149 (M), which is D8 | **TRY as an engine arm** |
| **Ollama** | 189k stars, MIT | `keep_alive`, max loaded models, MLX runner default on Apple silicon with prefix trie cache and MTP for some models (S) | No confirmed thinking token budget; fixed 8 GiB MLX prefix budget caused swap (issue 18131, V); Splash vendor table puts Ollama at 24 tok/s vs Splash 74 on the 27B (V). Abliterated GGUF works but memory policy is opaque | **KEEP OURS** |
| **LM Studio** (Bionic, `lms`, llmster) | App is proprietary; mlx-engine MIT | JIT load, TTL, auto-evict (one JIT model at a time by default), and Splash as a runtime option (V) | Cannot ship inside an AGPL product to other homes; one-model auto-evict default fights our residency; a June 2026 bug left LM Link models outside auto-evict (V) | **KEEP OURS** (fine as Jesse's personal tool) |
| **mlx-lm server** | 7.8k, MIT | Basic serving, prompt cache | Fewer lifecycle features than oMLX, which wraps it | KEEP OURS |
| **vllm-metal** | 2k, pushed today, Apache-2.0 | Continuous batching, batched MTP, GGUF and hybrid models (V); beat mlx_lm and llama.cpp on 8 mixed requests (V, earlier report) | Docs lag code (S); single-user decode below Splash; hybrid prefix cache experimental | **WATCH** |
| **SGLang** | No Apple GPU path of note | | | Not applicable |
| **Exo** | 49k, last push 2026-11-06 | Multi-Mac clustering over Thunderbolt 5 RDMA | One Studio; adds nothing until a second Mac | Not applicable |
| **Jan, Msty** | Desktop apps | Wrap llama.cpp | Consumer apps, not headless engines | Not applicable |
| **llama-swap** | 6.4k, pushed today, MIT | Swaps any command (could launch Splash) per request with groups and TTL | Group semantics confusing (V issue 749); no memory awareness; router mode covers llama-server; Stack governor covers the rest | KEEP OURS |
| **uzu** (Mirai) | 3.4k, MIT | Apple-silicon engine | 19 tok/s in Splash's vendor table on the 27B | Not applicable |

**Honest speed picture.** On Apple silicon, Splash and Kapitsa are the two engines that publish clear wins on our exact models, both vendor numbers. Splash's own README claims 281 tok/s on the 35B on an M5 Max; we measure 149 (M). Either our launch is leaving speed on the table (presence penalty, draft not engaging, memory cap; D8) or the vendor number is a short-prompt best case. A Splash conformance and speed check is cheaper than switching engines.

## 2. Gateways, routers, orchestration

| Project | Facts | Verdict |
|---|---|---|
| **LiteLLM** | 64k stars, active. PyPI release pipeline compromised twice in 2026: 1.82.7 and 1.82.8 on 2026-03-24 (credential stealer, TeamPCP), and 1.107.0 plus Docker images on 2026-10-21 (S, multiple security vendors) | **Do not adopt.** A credential-stealing dependency on a household hub breaks the fixed goal. Also redundant: Home is the Stack's only caller |
| **Bifrost** (Maxim) | 10k, Go, Apache-2.0, active | Built for many cloud providers; we have one local backend per role. KEEP OURS |
| **vLLM Semantic Router** | 6.6k, active; classifier sends a prompt to a reasoning or non-reasoning model; paper claims +10.2 pts MMLU-Pro, 47% less latency (S) | Wording classifier (rule 1), vLLM-shaped, and the decision sheet already rejects a model-picking router at 399 ms resident. Its idea (reason only when needed) is what B1 tests with measured signals. **No** |
| **RouteLLM, Portkey, llm-d, OpenRouter-style** | Cloud or Kubernetes multi-tenant routing | Not applicable |
| **Adaptive thinking in runtimes** | llama-server `--reasoning-budget` and budget message; Splash `--thinking-token-budget`, `--thinking-end-text`, effort levels; vLLM reasoning-budget injection (V) | **ADOPT PARTLY**: let the engine enforce budgets and the end text; keep the escalation decision (B1) in Home, measured |

## 3. Agent, context, memory and research frameworks

| Project | Facts | Verdict |
|---|---|---|
| **LangGraph / LangChain** | Mature, Python and JS | Home's turn engine carries multi-person identity, child gates, ratings, the cache contract and the research tiers. A graph framework would sit beside those, not replace them. KEEP OURS |
| **Letta** | 25.6k, Apache-2.0, last push 2026-10-18; pivoted in March 2026 to Letta Code as flagship, sleep-time work moving to client subagents (S) | Momentum moved away from the server memory product. Its ideas (memory blocks, sleep-time consolidation) match C4 and the frozen memory block in C1. WATCH ideas only |
| **Pydantic AI, smolagents, Haystack, LlamaIndex** | Python agent and RAG kits | Home is Bun and TypeScript; a Python sidecar for the turn path adds a hop and a second definition (principle 1). KEEP OURS |
| **DSPy and GEPA** | DSPy 39k, GEPA 7.7k MIT, ICLR 2026 oral (V). DSPy docs say the reflector must be strong (V) | **ADOPT PARTLY** for I1: standalone `gepa` offline over exported examples, Max as reflector, output is a prompt string we commit. No runtime dependency |
| **Local deep research** | LangChain `open_deep_research` archived (GitHub API); `local-deep-research` 9.7k, MIT, pushed today, SearXNG plus any OpenAI-compatible endpoint (V) | KEEP OURS for product. **Use `local-deep-research` as a comparison arm** on the R1 V eval: if it beats our Max tier, we learn what to port |
| **MCP gateways** | Many, young | Stack already brokers tools and egress. KEEP OURS |
| **Coding harnesses** | Pi (in use), OpenCode 231k active, Goose 57k active (Linux Foundation AAIF), mini-SWE-agent 10k active (uses LiteLLM underneath), OpenHands (CVE-2026-33718 fixed, S), **Aider last push 2026-05-22** (stalled) | KEEP Pi via pi-lane. Splash ships `splash pi` and Kapitsa launches pi, which could replace pi-lane's warm-up and engine plumbing (try). mini-SWE-agent only as a reference harness in an isolated venv with LiteLLM pinned to a clean version |

## 4. Eval and optimization tooling

| Tool | Facts | Verdict |
|---|---|---|
| **Inspect AI** | 3.4k, MIT, pushed today; providers include any OpenAI-compatible endpoint, vLLM, Ollama (V); solvers, scorers, model-graded judges, per-sample JSON logs, log viewer, retries, epochs | **ADOPT PARTLY** as the Phase 0 runner (0.2, 0.4). Our arms become solvers; judges become scorers; the frozen sample is a dataset. Stays fully local |
| **lm-evaluation-harness** | 14.6k, MIT, active | ADOPT PARTLY for quant and model capability checks (C5, model vetting); logprob tasks need llama-server since Splash has no logprobs |
| **promptfoo** | 28k, MIT, OpenAI announced acquisition 2026-03-09 and says it stays open (V) | Good for regression assertions and red-team (refusal probe), but owned by a cloud vendor and sends anonymous telemetry unless disabled (my understanding, verify). WATCH; Inspect covers the same |
| **DeepEval** | Python metrics library | Overlaps Inspect. Skip |
| **Langfuse / Phoenix** | Langfuse MIT core, ClickHouse-owned since 2026-01, self-host needs ClickHouse, Postgres, Redis, object store (V). Phoenix is a single container on OpenTelemetry | WATCH. The Stack already logs `prompt_n`, `cache_n`; Phoenix only if per-turn traces become a daily need |
| **LiveBench, SWE-bench runners, Terminal-Bench 2 (Harbor)** | Public suites; harness choice moves TB2 scores by 20+ points (S) | Use Harbor plus Pi for coding gap measurement, not as a product part |

## 5. Verdicts with tests, cost and what breaks

**A. Splash native knobs instead of Stack translation (ADOPT).** Set role defaults at launch (`--thinking-token-budget`, `--default-reasoning-effort`, `--thinking-end-text`, `--idle-release`, `--max-memory`), pass the per-request field Splash reads (`thinking_token_budget`), delete the Stack's renaming and clamping code, and read `prefix_tokens`, `lost_state`, `reuse_end` for cache misses (D7). Breaks: nothing on Huihui (same weights); the Stack's 2,000 ceiling becomes a launch flag. Migration: about half a day. **1-hour test:** launch the 35B with `--thinking-token-budget 512`, send 10 reasoning prompts with no budget field, then with `thinking_token_budget: 3000`; count reasoning tokens. Then a 10-turn replay logging `lost_state` and `reuse_end`, which names the exact token where the cache breaks.

**B. llama-server router for helper roles (ADOPT PARTLY).** One router process with a preset INI generated from the Stack's catalog records (judge 4B, embedder, reranker, vision reader, Reduced chat), `--models-memory-margin` sized from the governor, `--sleep-idle-seconds`. Gains: fewer processes to supervise, logprobs for K2 and K5 (blocked on Splash), DRY and reasoning budget per preset, `draft-mtp` and n-gram spec to test. Breaks: the governor must treat the router as one tenant with variable size; pinning moves from per-process args to one generated INI plus one binary sha. Migration: one to two days. **1-hour test:** off the live hub, router with three presets (judge, embedder, reranker), run `judge-eval.ts` and an embed batch through it, confirm identical outputs to today's processes, check LRU eviction at a tight memory margin and the `is_sleeping` flag after idle.

**C. Inspect AI as the harness runner (ADOPT PARTLY).** Saves building the raw-arm runner, logging, retries and the review page. Breaks: Python enters the dev toolchain (dev only, not shipped). **1-hour test:** port 20 prompts of `sample-v1` as an Inspect dataset, one solver per arm against Splash, one model-graded scorer on the local judge; confirm logs carry `finish_reason`, cached tokens and timings, and that a rerun reuses cached arms.

**D. Kapitsa engine arm (TRY).** If its vendor numbers hold, decode gains of 25% over Splash's own claim, and it would answer D8. Breaks: unknown abliterated import, unknown thinking-budget support, one more young vendor; our draft is DFlash2, Kapitsa uses its own KFlash drafts. **1-hour test:** import the Huihui 35B GGUF; if refused, stop. Otherwise run the uncensored refusal probe (20 prompts), then tok/s and first token on the 5.5k prompt against Splash 1.7.5 at the same sampling, temperature 0.7.

**E. GEPA offline for I1 (ADOPT PARTLY).** Breaks nothing at runtime. **1-hour test:** 50 labelled claim-check examples, small budget, Max reflector, compare held-out F1 to the current prompt.

**F. oMLX over Splash as the LLM pool (WATCH).** Would replace much of the Stack supervisor's LLM side with a maintained pool, live per-model sampling and an admin API. Breaks: the lease and media governor still need a say in memory, so we would have two memory managers; draft pairing and abliterated imports through oMLX unverified; Python service in the shipped stack. **1-hour test:** oMLX 0.7.x with the Splash external engine, load the Huihui 35B, confirm the draft engages (tok/s within 5% of bare Splash), tool bench at 16 tools, refusal probe, and pin plus memory-guard behaviour when the 4B judge also loads.

**Not adopting:** LiteLLM (two 2026 supply-chain compromises), Ollama and LM Studio as engines (slower on our models, opaque memory, licence), semantic and model routers, LangGraph, Letta, LlamaIndex for the turn path, Langfuse for now.

## 6. Where we reinvent and where we are right

Reinventing something mature: per-request parameter translation and clamping (Splash and llama-server do budgets, effort and end text); multi-process llama-server supervision (router mode); idle unload (both engines have it built in); cache-miss forensics (Splash usage fields); the eval runner (Inspect); prompt search (GEPA). Sampling drift (D1) is self-inflicted: two records exist. Keep one record in the Stack catalog that generates engine launch flags or presets, and have Home send no sampling.

Justified: the memory governor and heavy lease (no project coordinates a 93 GB LLM with diffusion, video, music and TTS on one machine); sha pinning and signed packages; child and teen gates, ratings and egress control; the household turn engine; the research loop (the main open alternative is archived, the other is a comparison arm); Pi as the coding harness (lean prompt suits local models, S).

## 7. Top 5 by (headaches removed x chance it works) / cost

1. **A. Splash native knobs and usage diagnostics.** Removes D22, part of D7 and D3, the clamping layer. High chance, half a day.
2. **C. Inspect AI runner.** Removes most of Phase 0 runner work and future eval plumbing. High chance, a few hours to port.
3. **B. llama-server router for helper roles.** Removes per-role supervision, unblocks logprobs (K2, K5, D23). Good chance, one to two days.
4. **D. Kapitsa arm.** Possible speed gain and an answer to D8 for one hour. Low to medium chance (abliterated import unknown).
5. **E. GEPA offline.** Small, safe, already planned; replaces a hand-rolled optimizer.

Honorable mention: oMLX over Splash (F), the only project that could replace the LLM half of the supervisor wholesale; test after A and B, since A and B shrink what it would replace.

## Gaps

No engine was run. Splash and Kapitsa speed figures are vendor. Kapitsa's abliterated import, thinking budget and tool fidelity are unknown. oMLX's draft passthrough to Splash is unverified. Ollama's thinking budget is unconfirmed either way. promptfoo telemetry default stated from memory.

Sources: https://github.com/incoai/splash , https://raw.githubusercontent.com/incoai/splash/main/docs/server.md , https://raw.githubusercontent.com/incoai/splash/main/docs/api.md , https://raw.githubusercontent.com/ggml-org/llama.cpp/master/tools/server/README.md , https://huggingface.co/blog/ggml-org/model-management-in-llamacpp , https://github.com/jundot/omlx , https://newreleases.io/project/github/jundot/omlx/release/v0.7.1 , https://github.com/nace-ai/kapitsa , https://github.com/ollama/ollama/issues/18131 , https://lmstudio.ai/docs/api/ttl-and-auto-evict , https://x.com/lmstudio/status/2101110349340586268 , https://vllm.ai/blog/2026-09-22-vllm-metal-v0-28-0 , https://github.com/mostlygeek/llama-swap , https://docs.litellm.ai/blog/security-update-march-2026 , https://cloudsmith.com/blog/litellm-1-107-0-compromised-on-pypi , https://github.com/maximhq/bifrost , https://arxiv.org/abs/2510.08731 , https://dspy.ai/api/optimizers/GEPA/overview/ , https://github.com/gepa-ai/gepa , https://github.com/UKGovernmentBEIS/inspect_ai , https://openai.com/index/openai-to-acquire-promptfoo/ , https://clickhouse.com/blog/clickhouse-acquires-langfuse-open-source-llm-observability , https://latent.space/wiki/letta-ai-558a42a5/ , https://github.com/langchain-ai/open_deep_research , https://pypi.org/project/local-deep-research/ , https://github.com/SWE-agent/mini-swe-agent , https://www.codesota.com/benchmark/terminal-bench
