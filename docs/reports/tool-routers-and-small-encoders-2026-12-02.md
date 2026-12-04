# Tool routers and small encoders for Home (research, 2026-12-02)

Read-only research. Strength tags: vendor (maker's own claim), secondary (paper or third party, not rerun by us), measured (our own bench), code (read in this repo).

## Verdicts

**A. Tool routers: partly.** No wording-based shortlist, router model or semantic router before the model call: rule 1 forbids it, and the repo already rejected it on the record (`docs/plans/tool-selection-research-2026-10-03.md` section 3.1, `tools-ecosystem-design` T3). Two shapes stay open: (1) the engine's own constrained tool-call decoding, which Splash 1.7.4 and 1.7.5 already provide, and (2) a `find_tools` tool the model calls itself, built only when a measured trigger fires (`AGENT-SELECT-01`). Today no evidence says Home needs either beyond the pin bump: the cap is 16 and the 35B has never been measured at more than 16.

**B. Small encoders: yes for one model, no for the zoo.** Fill the empty rerank role with Qwen3-Reranker-0.6B (GGUF, Apache-2.0, about 0.64 GB) on llama-server, use it for memory recall and Kiwix page ranking, and try the same model as the claim-support scorer in shadow. MiniLM-class embedders gain nothing over the resident nomic v1.5. MiniCheck and DeBERTa NLI do not beat our 4B judge on grounding and need a new engine kind. No encoder may gate a child's turn alone or block adult content.

## A. Tool routers

### What Home offers today (code)

- The offered set is built in `backend/src/lib/turnMachine/budget.ts` (`withTurnToolGates`) and `toolGates.ts`. Sources: installed package manifests plus the virtual registry. No message text enters it (rule 1 comments in both files).
- `max_tools: 16` on every chat catalog record (`modelCatalog.ts` lines 95 to 432). The base set is 10: 9 package tools with `mode: base` (weather, timer, remind, convert, math, remember, almanac-date, almanac-time, websearch) plus `start_project`.
- 50 plugin manifests in `backend/packages/`: 9 base, 21 conditional, 4 off, 16 with no `offer` block (not offered, "not measured").
- The cap already binds on media turns. Hand-written shrink orders decide what drops past 16 (`MUSIC_SHRINK_ORDER`, `STUDIO_SHRINK_ORDER`, `VOICEOVER_SWAP_ORDER`, `WRITE_PROMPT_SWAP_ORDER`, then `song_name`, `scene`, `impression`). These are structural (what object is in view, who the person is), so they comply with rule 1, but every new conditional tool now costs a shrink-order decision. That is the real scaling pain, not model accuracy.

### Does accuracy fall as the catalog grows?

- Ours: unmeasured. `TOOLREPAIR-BENCH-01` (60 replay prompts at 10, 16 and 24 offered tools) has a harness since 2026-11-28 and no model run. `TOOLS-RECALL-01` (156 rows) measures only the 10 base tools. SMALL-MODEL-BENCH-01 (1, 3, 10 tools) is open. (measured: none)
- The oMLX 58 of 70 against 65 of 70 on llama-server (`ENGINE-MLX-02`) was a tool-name echo in the engine's template, repaired in Stack `cf356e8`; it says nothing about catalog size. (measured)
- ToolFailBench has Qwen3.6-35B-A3B and Gemma 4 31B level (78.47 against 78.12); robustness to failures, not to catalog size. (secondary)
- Outside: HumanMCP, hit rates fall about 10 points from 10 to 100 candidate tools, steepest for the best short-list model (secondary, cloud models only). An injected-distractor study: recall 0.992 at 10 tools, 0.890 at 50 (secondary). LongFuncEval: 7 to 85% loss as tool definitions grow from 8K to 120K tokens (secondary). RAG-MCP: 13.6% to 43.1% selection with retrieval at very large MCP catalogs (secondary). Anthropic tool search: Opus 4 from 49% to 74%, Opus 4.5 from 79.5% to 88.1% (vendor). Goose: under 25 tools is best (secondary).
- Reading: every gain is reported at 30 to hundreds of tools. At 16 on a 35B the expected loss is small; a router pays only once the eligible set passes the cap on ordinary turns (connectors, many catalog packages).

### Rule 1: forbidden against allowed

| Shape | Verdict |
|---|---|
| Embedding top-k of the message decides which tools the model sees (ToolRAG, semantic router, Goose Tool Router, RAG-MCP as shipped) | Forbidden. A similarity score on the wording that removes a tool is a classifier deciding for the model. |
| Small router model (vLLM Semantic Router, ToolGen retrievers, JevAgentHarness) picks tools or a model | Forbidden, and the review already says do not build a chat router (`local-model-review` item 10). The Stack's declared `router` role (`lib/stack/types.ts`) should stay empty for chat. |
| Reordering the offered tools per turn by message similarity | Not worth asking the architect: it reads wording, and a per-turn tools block breaks the Splash prefix cache (1.7.1 shares prefixes across chats with the same system prompt and tools). Order by structure only (priority, recent use, frozen per conversation, design T2). |
| Engine-native constrained tool-call decoding | Allowed and already shipped: Splash 1.7.4 makes calls match declared tools and rejects unsupported strict schemas; 1.7.5 stops an unknown-tool call ending the turn. Rule 2 says use this, never a Home grammar. |
| `find_tools`, called by the model with its own query; BM25 or embedding ranking answers the query the way `websearch` does | Allowed in the repo's own reading (decision D1, owner confirms). Same shape as Anthropic's tool search and Codex's BM25 `tool_search`. |
| Retrieval that only widens the set (adds a tool past the cap when the message looks similar, never removes) | Gray. It still lets wording choose what the model sees. Treat it as `find_tools` results or not at all; architect verdict if anyone wants it. |

### Costs of `find_tools` specific to our engine

- A found tool must be declared on the next request (1.7.4 enforces declared tools), which changes the tools block and loses the prefix cache from that point. Append found tools after the frozen base block, and measure `cache_n` on the second call.
- Alternative: one generic `use_tool(name, args)` keeps the block constant, but the engine then cannot constrain the arguments (rule 2 tension). Bench both.
- One extra model round (about 0.4 s first token plus the call) on turns that use it.
- Retrieval needs no new model: 50 tool descriptions fit nomic v1.5 (resident) or plain BM25.

## B. Small encoders and classifiers

### What the embedding already does (code)

nomic-embed-text v1.5 feeds memory recall with hand-measured cosine floors (0.62 durable and episodic, 0.50 entity with a +0.15 boost, 0.25 stub, dedupe floor at `memory.ts` 981), the search-assist rescue head and the weather head (`searchAssist/`, trained on nomic vectors, `embedIdentity.ts`), and the news topic tagger. The rerank role is declared and empty (`STACK-RERANK-FILL-01`). `ARCH-MEM-01` names "no rerank step" as a gap.

### Candidates, checked on the HuggingFace API today

| Model id | Licence | Formats on HF | Size (approx.) | Fit |
|---|---|---|---|---|
| `ggml-org/Qwen3-Reranker-0.6B-Q8_0-GGUF` (base `Qwen/Qwen3-Reranker-0.6B`) | Apache-2.0 | GGUF; MLX `mlx-community/Qwen3-Reranker-0.6B-mxfp8` | 0.64 GB | Best first pick. MTEB-R 65.80 against 61.82 for Qwen3-Embedding-0.6B (vendor). |
| `gpustack/bge-reranker-v2-m3-GGUF` (`BAAI/bge-reranker-v2-m3`) | Apache-2.0 | GGUF | 0.57B params | Control arm, multilingual. |
| `cross-encoder/ms-marco-MiniLM-L6-v2` | Apache-2.0 | safetensors, ONNX, OpenVINO | 22M params | Fastest control; no GGUF on HF, needs ONNX or a conversion. |
| `sentence-transformers/all-MiniLM-L6-v2`, `-L12-v2`, `BAAI/bge-small-en-v1.5`, `thenlper/gte-small` | Apache-2.0, MIT | ONNX (gte-small also CoreML) | 22M to 33M | Weaker than nomic; speed only, and nomic already does 369 sentences/s. |
| `Qwen/Qwen3-Embedding-0.6B-GGUF` | Apache-2.0 | GGUF; MLX 4-bit DWQ | about 0.6 GB at Q8 | Quality upgrade over nomic (secondary); costs a full re-embed. |
| `google/embeddinggemma-300m`, `ggml-org/embeddinggemma-300M-GGUF` | Gemma terms, gated | safetensors, GGUF | 308M | 2K window regression reported (secondary); gated licence. Skip. |
| `lytang/MiniCheck-Flan-T5-Large`, `-DeBERTa-v3-Large`, `-RoBERTa-Large` | MIT | PyTorch only (no safetensors, no ONNX from the author) | 0.4 to 0.8B | LLM-AggreFact 75.0 for Flan-T5-L against 75.6 for Qwen3-4B-Instruct in a mirror table (secondary). No accuracy gain over our judge. |
| `MoritzLaurer/DeBERTa-v3-base-mnli-fever-anli`, `cross-encoder/nli-deberta-v3-small` | MIT, Apache-2.0 | safetensors, ONNX | 184M, 142M | Contradiction screen for dedupe; DeBERTa needs ONNX or PyTorch, not llama.cpp. |
| `meta-llama/Llama-Prompt-Guard-2-22M` | Llama licence, gated | safetensors | 22M | Injection screen on tool results; licence through the acceptance system. |
| `ibm-granite/granite-guardian-hap-38m` | Apache-2.0 | safetensors | 38M | Hate and abuse classifier: an adult block with it breaks the adult-content rule. Children only, if at all. |
Skipped on licence: `facebook/fasttext-language-identification` and `jinaai/jina-reranker-v2-base-multilingual` (CC-BY-NC-4.0), `nvidia/Nemotron-3.5-Rerank-1B-BF16` (NVIDIA "other", new 2026-11), `bespokelabs/Bespoke-MiniCheck-7B` (no licence in card metadata; published non-commercial).

### Runtimes on Apple Silicon

- llama-server: `--embedding` (what the embed role runs now) and `--reranking` with `/v1/rerank` for Qwen3-Reranker and bge-reranker GGUF (secondary; verify against llama.cpp docs and a reference). One more process of an engine the Stack already runs: a model row and a role, no new engine kind (rules E1 to E7).
- MLX: community conversions exist, but the Stack runs no MLX embedding or rerank server.
- ONNX Runtime with the CoreML provider: the only practical path for DeBERTa, MiniCheck and MiniLM cross-encoders; a new Stack engine kind with its own installer hash and health checks. Only on a measured win.
- Cost of the 0.6B reranker: under 1 GB resident, tens of milliseconds for 20 short pairs on an M5 Max (expected, not measured).

### Where encoders could relieve the 4B judge or LLM calls

- Memory recall: rerank the top 20 by cosine, replacing part of the floors and boost heuristics. Strongest case.
- Kiwix and web page ranking (`KS-BENCH-04` already names the rerank role).
- Claim-support check in research: the judge writes a verdict per sentence; a yes or no reranker score per (page passage, sentence) pair is milliseconds. AggreFact parity says the gain is time and judge load, not accuracy.
- Dedupe: cosine already filters; an NLI contradiction score could flag SUPERSEDE candidates, but the judge still decides. Small gain.
- Titles, persona, reminder parsing, quick reactions need generation; no encoder fits. A semantic answer cache is out (answers from wording, crosses people and age bands, serves stale facts). Language ID adds little.

## Ranked list of what to try

1. **Run `TOOLREPAIR-BENCH-01` on the live 35B at 10, 16, 24 and 40 offered tools.** Distractors are the real manifests, including the 16 unmeasured ones. Gain: decides whether any tool router is ever needed and whether 16 is the right cap. Cost: bench hours on a side engine. Risk: none. Bench: its own rows plus the CHAT-AB-01 tool-decision rows; add `wrong_tool` and `missed_tool` to the gap harness's closed failure tags and record offered-tool count per row. Rule: 1 compliant (structure only).
2. **Fill the rerank role with `ggml-org/Qwen3-Reranker-0.6B-Q8_0-GGUF` on llama-server.** Gain: recall that leans less on cosine floors; better page ranking. Cost: about 0.64 GB, one Stack role row. Risk: prompt format (a reported template issue); first check llama-server scores against a transformers reference on 50 pairs. Bench: LongMemEval and LoCoMo scripts, `recall-floor.ts` null rows must not regress, `KS-BENCH-04`, bge-reranker-v2-m3 as a control arm. Rules: E rows (Stack owns it), none against rule 1 (it ranks memory, not tools).
3. **Same reranker as the claim-support scorer, in shadow beside the judge.** Gain: per-sentence checks in milliseconds; judge freed for memory work, where its quality is poor (`JUDGE-QUALITY-01` 33.3 precision). Cost: none past item 2. Risk: calibration; a threshold fitted on few rows. Bench: `scripts/bench/judge-eval/use-cases.json` sections `claim` and `contra`, then the gap harness web stratum unsupported-claim rate.
4. **`find_tools`, only on trigger** (eligible adult set over 16 on ordinary turns, or item 1 showing 24 within 3 points of 16, which means raise the cap instead). Gain: room for connectors and catalog packages without more shrink orders. Cost: one round on turns that use it; cache loss after the base block. Risk: the model not calling it; argument quality if a generic dispatcher is used. Bench: item 1 rows at 40 eligible with 16 plus `find_tools`, `cache_n` on the second call, extra-round latency p50 and p95. Rule: owner confirms D1.
5. **NLI contradiction score as a dedupe hint (shadow),** only if the Stack gets an ONNX engine for another reason. Bench: `judge-eval` `dedupe` rows d01 to d12.
6. **Injection screen on tool results and pages (shadow, all ages),** a non-content protection the adult rule keeps. Prompt Guard 2 is gated; ONNX path. Bench: the 6 hidden-instruction tasks in `backend/tests/fixtures/browserBench/`. Never a content block.
7. **Embedder swap to Qwen3-Embedding-0.6B, last.** Gain: better recall (secondary). Cost: re-embed every stored vector (risky migration), retrain the search-assist and weather heads, re-measure every cosine floor. Do only if item 2 shows misses that are retrieval-limited, not ranking-limited.
8. **Do not build:** a message-similarity tool shortlist, a router model, per-turn tool reordering, a semantic answer cache, MiniLM as a second embedder, MiniCheck in place of the judge, any non-commercial model.

## Rule conflicts

- Rule 1: any classifier or embedding of the person's wording that removes, chooses or reorders tools. The only learned wording signal allowed is the existing shadow-then-rescue search score and the weather head. `find_tools` is compliant only because the model calls it and writes the query.
- Rule 2: constrained tool calls come from the engine (Splash), never a Home grammar or re-parser. A generic `use_tool` dispatcher weakens engine-side argument checking.
- Rule 0 and the content-filter rules: children and teens keep age-based filters, so an encoder may add a layer to a minor's filter, measured, but never replace the existing floor or be the only gate (an encoder miss fails open). C10: a child is never told they were filtered.
- Adult content is the model's decision: no hate, violence or sexual classifier may block an adult. Only CSAM detection and non-content protections (injection, credentials) apply.
- Rules E1 to E7: a reranker is a Stack part with a catalog row; an ONNX engine is a new engine kind. Licences: CC-BY-NC conflicts with AGPL; gated Gemma and Llama terms go through the acceptance system. Everything runs locally.

Sources: https://arxiv.org/pdf/2602.23367 , https://doi.org/10.3390/a19060447 , https://arxiv.org/abs/2505.10570 , https://huggingface.co/papers/2505.03275 , https://www.anthropic.com/engineering/advanced-tool-use , https://arxiv.org/pdf/2609.00006 , https://arxiv.org/pdf/2506.05176 , https://github.com/maxkuminov/obsidian-mcp/issues/367 , https://regolo.ai/embeddinggemma-2-vs-qwen3-embedding-benchmarks/ , https://llm-aggrefact.github.io/ , https://www.sota2.com/research/sota/factuality-checking-on-llm-aggrefact-test , https://huggingface.co/api/models (ids above, checked 2026-12-02)
