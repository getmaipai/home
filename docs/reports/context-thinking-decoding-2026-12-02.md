# Context, thinking and decoding: inference-time levers (2026-12-02)

Read-only research. No engine was called and no bench was run. Tags: [V] vendor, [S] secondary or preprint, [P] peer-reviewed, [M] measured here earlier, [C] our code read today, [I] my inference. Fixed goal used here (Jesse's correction): household data never leaves the home. Rules and earlier reports are treated as claims.

## Bottom line

1. **The chat model's architecture changes the context advice.** Qwen3.6-35B-A3B has 40 layers: 30 Gated DeltaNet (linear) and 10 gated full-attention layers with 2 KV heads of 256 dims [V]. That is about 20 KB of KV per token at 16-bit, so 131k costs about 2.7 GB and the native 262,144 about 5.4 GB [I]. KV quantization, KV eviction and sparse attention buy almost nothing on this model. The real context costs are (a) quality loss on long inputs and (b) prefix-cache misses, which are worse on hybrid models because the linear-attention state cannot be trimmed back to a shared prefix; reuse only works from saved checkpoints [S].
2. **Home's prompt defeats the cache in two ways** [C]: the volatile block rides in the final user message and is dropped when that turn is replayed, and the Qwen3.6 template drops earlier reasoning unless `preserve_thinking` is set, which nothing sends. The card says `preserve_thinking` improves KV cache use [V].
3. **Thinking is underpowered when on.** Home's toggled budget is 512 tokens on every chat model [C]; the Stack ceiling is 2,000; published knees for Qwen3-class math sit near 2,000 to 3,000 tokens [S].
4. **The best "knows when it does not know" signal we can get cheaply is sample agreement** (DART, DeepConf), which Splash's 8-request batching makes affordable. Hidden-state probes need engine internals we do not have.

## 1. Context

**Advertised versus usable window.** RULER lists Qwen3-30B-A3B as claimed 128k, effective 64k [P benchmark, maintainer-run]. Qwen's own table: 79.2 at 128k non-thinking, 75.0 thinking for that size [V]. Chroma's "context rot" study (18 models incl. Qwen3) finds reliability falls with length even on simple tasks, faster with near-miss distractors [S]; NoLiMa agrees [P]. No public long-context number exists for Qwen3.6 beyond LongBench v2 59.0 and AA-LCR 58.5 for Qwen3.5-35B-A3B [V]. Reading: past roughly 32k to 64k of history, more verbatim history hurts more than it helps (I, from the above).

**Our window.** Chat launches at 131,072; the model is native 262,144 and its card says keep at least 128k for thinking and needs no YaRN below 262k [V]. The memory budget is 39.7 GB against 21 to 23 GB resident [M], so 262k fits with about 2.7 GB more [I]. Rule 4 says the engine is never launched below what the machine holds; 131k breaks that on its own terms. Max's 32k pin is cheap to lift too (Qwen4 report).

**Capacity window versus history window (recommendation).** Launch at 262k so documents, search pages and code fit, but fold conversation history earlier, at a fixed history size (start at 48k, test 32k and 64k), not at the window edge. Gain: fewer distractors, smaller prefill, the same rolling summary path. Cost: more folds. Risk: a detail folded too early; episode recall covers it. Measure: gap-harness long-conversation slice and a needle-in-own-history probe at 16k, 48k, 96k. **Rule conflict:** rule 4's "history is sized from the engine's reported context length" ties history to capacity. That half looks outdated given context-rot evidence; the launch half is fine.

**Compaction.** "The Complexity Trap" (NeurIPS 2025) found plain observation masking halves agent cost and matches LLM summarization; a hybrid saved 7 to 11% more [P]. Rule 4 already clears old tool results first, then folds in blocks. That matches the evidence; keep it.

**Memory retrieval versus stuffing.** Mixed. Full context beats Mem0-style fact memory for small histories (ConvoMem: 70 to 82%, "first 150 conversations don't need RAG") [S]; retrieval beats full context on 115k-token histories (Engram on LongMemEval-S: 83.6 versus 73.2 at 8 times fewer tokens, with facts plus raw chunks) [S]; one independent study found full history 33 to 35 points better on two of three tests [S]. Home's shape (verbatim recent window, summary, episode recall, memory facts) is the hybrid that wins. Add raw-chunk recall next to facts if the gap harness shows lost detail.

**Non-append-only prompts on a hybrid model.** llama.cpp issues show Qwen3.5 and 3.6 reprocessing the whole prompt when a change lands before the last checkpoint [S]; Splash 1.6.1 resumed only from the request end or a 4,096-token checkpoint [M]. Fix on merit, in order:
- Replay each user turn exactly as it was sent, volatile block included, or move the volatile block after the person's words in a form that is replayed verbatim. Keep the block short (clock, scene) so stale copies cost little; or replay old turns with the block stripped only at fold time, when the cache is rebuilt anyway.
- Send `preserve_thinking: true` for adult thinking turns, so the previous assistant message renders the same way twice. Cost: earlier reasoning stays in the window (fold clears it).
- Accept one full re-prefill per summary fold; folds are blockwise, so this is rare.
Measure: `cache_n` over `prompt_n` per turn (Home already reads both [C]) and first-token time, before and after, with Splash 1.7.5's `--cache-history-spacing` set.

**Persistent and SSD prefix cache.** Splash's disk cache is off for privacy (SPLASH-DISK-01) [C]. Under the corrected goal, a cache on the hub's own disk never leaves the home; it is the same class of data as the conversation database. **Rule looks outdated.** Merit: faster first token after an engine restart, a Max lease or a video yield. Conditions: purge on conversation delete and for temporary chats, cap the size. Measure: first token on the first turn after a restart.

**KV quantization, eviction, sparse attention, offload.** Skip on chat: q8 would save about 1.3 GB at 131k [I], and MLX TurboQuant ports show gains below 16k are negligible and 5 to 10% at 32 to 64k [S]; 4-bit affine KV breaks small models [S]. Eviction (SnapKV-class) and sparse attention target dense full-attention KV, which this model mostly does not have. The judge's q8_0 at 40k is fine for Qwen (KL under 0.04, earlier report).

**Prompt compression.** Skip: it breaks caching, and prefill is already fast [I].

## 2. Thinking

**Budgets.** Qwen3-8B accuracy plateaus near the entropy-predicted average budget (about 2.8k on MATH-500) and falls sharply below it [S]. Thinking tokens grow with model size while accuracy flattens above 8B [S]. Qwen3.6 is verbose; the card suggests 32,768 output tokens for most queries [V]. A 512 cap truncates most real reasoning [I]. Measure at 512, 1,500, 3,000, 6,000 on the gap harness reasoning slice and CHAT-AB-01 with thinking on, plus thinking tokens over budget and forced-end rate.

**Per task.** OptimalThinkingBench: non-thinking Qwen3 scores at or below 20% on hard items; thinking wastes tokens on simple ones [S].

**Adaptive thinking without a wording classifier.**
- **DART** (training-free): sample two short no-think drafts; if they agree, answer; if not, think with a budget set from their entropy. Reported: accuracy kept or improved in most settings, 32 to 73% fewer thinking tokens, up to +9 on olympiad math [S]. Fit: Splash batches up to 8 requests, so two drafts share the prefix and run together [I]. Cost: two short drafts per turn (first-token delay grows by one short draft). It also yields an agreement score, which is a "do I know this" signal.
- **Early exit** at confidence (Qwen3.5-27B: 81.6% versus 82.7% always-thinking with 72% of tokens) [S]. Needs per-token confidence from the engine.
- **Rule conflict:** the program index says rule 1 rejects "an automatic think-harder gate." Rule 1's text is about wording rules choosing search or tools. A gate driven by the model's own samples is not a word rule; that reading of rule 1 looks too broad. THINK-DEFAULT-01 (thinking off unless toggled) is a product choice worth re-testing against the gap harness.

**Parallel thinking and self-consistency.** DeepConf (ICLR 2026) filters parallel traces by token confidence: up to 84.7% fewer tokens than full voting at equal accuracy on AIME [P]. For a home hub, 4 to 8 traces is the ceiling. Use for Max or explicit "think hard" turns, not by default.

**Skip:** reasoning distillation (already in the models we run) and latent reasoning (research only; a 2026 critique finds Coconut answers without its latent tokens [S]).

## 3. Decoding

**Speculative decoding.** Already on: DFlash2 draft for chat and coding [C]. DFlash matches EAGLE-3 acceptance with higher speedup through parallel block drafting [S]. On a mixture-of-experts target, verifying a long draft loads the union of experts the drafted tokens pick, which can approach all experts; MoE-Spec and Cascade report the static draft length is wrong for MoE (Cascade +7 to 14% by adapting it) [S]. Action: sweep Splash's draft block length (if exposed) on chat and Max; measure tok/s and acceptance on CHAT-AB-01 prompts at temperature 0.7, not greedy. Qwen3.6 also has native MTP heads [V]; DFlash already beats MTP-class drafts in vendor numbers, so MTP is a fallback for llama-server only.

**N-gram and prompt lookup.** 1.5 to 2 times on outputs that copy their input (code edits, rewrites); little on chat [S]. llama.cpp's `ngram-mod` notes MoE needs long drafts [V]. Fit: the coding lane and "edit my text" turns, if Splash can stack it with DFlash; else a llama-server A/B only.

**Diffusion and parallel decoding models.** Open diffusion LMs still trail same-size autoregressive models; DiffusionGemma claims up to 4 times [V via S]; no Apple Silicon engine we run. Watch only.

**Samplers.** Min-p's ICLR 2025 oral claimed gains; a reanalysis of its own human data finds it indistinguishable from baselines almost everywhere [S]. No independent study supports DRY, XTC or top-n-sigma for quality; their case is loop control. The card's values are the best prior. Constrained decoding: nothing new beyond the earlier report.

**Batching.** vllm-metal now does continuous batching and Qwen3.6 hybrids; on 8 mixed requests it beat mlx_lm (3.64 s versus 10.99 s) and llama.cpp (5.33 s) [V]. Its hybrid prefix caching is experimental and excludes speculative decoding [V], which our latency depends on. Watch, do not switch.

## 4. Other levers

- **Weight quantization.** Unsloth KLD for the 35B class (Qwen3.5 proxy): Q4_K_M 0.0192, UD-Q4_K_XL 0.0137, Q6_K_XL 0.0041 [V]. Supports the earlier Q6 proposal; abliteration adds its own unmeasured loss. No Qwen QAT exists; Gemma 4 has QAT checkpoints [V].
- **MoE expert pruning (REAP, ICLR 2026).** About 50% of experts pruned nearly lossless on a 480B coder; mean 1.9% coding loss across five models incl. Qwen3-30B-A3B [P]. Fit: Max, which streams about 27 GB from SSD per [M]; a 25 to 30% prune could make it fully resident and much faster. Risk: calibration-set bias drops rare knowledge (languages, trivia), exactly what a ChatGPT comparison probes; stacking on an abliterated file is untested.
- **Skip:** expert offload (Max already streams), LoRA hot-swap (no household adapter to serve; Splash support unknown), model merging, test-time training, token-level routing, retrieval-augmented decoding (no engine support, small gains here).
- **Uncertainty probes (semantic entropy probes).** Cheap but need hidden states [S]; 2026 work says combine signals and calibrate a threshold per model [S]. Not reachable through an OpenAI-style API; use sample agreement and logprobs instead.

## Ranked: try first (speed, quality, knowing when it does not know)

1. **Append-only replay plus `preserve_thinking`** (section 1). Speed. Measure `cache_n`/`prompt_n`, first token, then CHAT-AB-01 to confirm no quality change.
2. **Thinking budget sweep with a wrap-up before the forced end** (512 / 1,500 / 3,000 / 6,000). Quality. Gap-harness reasoning slice, CHAT-AB-01 thinking on, loop probe.
3. **Launch chat at 262,144 and fold history at a fixed 48k** (test 32k, 64k). Quality and prefill. Gap-harness long-conversation slice, own-history needle probe, peak memory.
4. **DART-style two-draft agreement**, offline first on gap-harness prompts: log agreement against correctness (AUROC, risk-coverage), then try it as the thinking trigger. Quality, cost and "knows it does not know."
5. **Per-turn confidence logging** from token logprobs (DeepConf-style lowest-group confidence) if the engine exposes them; calibrate a hedge threshold against gap-harness labels. Knowing.
6. **Local persistent prefix cache** with purge-on-delete. Speed after restarts and Max leases. First turn after restart.
7. **Draft length sweep for DFlash on the MoE models.** Speed. tok/s and acceptance at sampling temperature.
8. **Q6 chat weights** (earlier report) with the KLD numbers above as backing. Quality, tool calls.
9. **REAP-pruned Max to remove SSD streaming.** Speed for Max. tok/s, gap-harness trivia and multilingual slice, refusal probe.
10. **Prompt lookup for the coding lane**, if stackable with DFlash. Speed on edits. pi-lane tok/s on rewrite tasks.

## Settings that look wrong or stale

- **Toggled thinking budget 512** on every chat catalog entry (`backend/src/lib/modelCatalog.ts`, `thinking_budget_tokens_toggled`) [C]: far below published knees and the Stack's own 2,000 ceiling.
- **Chat window 131,072** against native 262,144 that fits in the 39.7 GB budget [C, V, I]; the catalog's own "262k context" pro line contradicts the launch.
- **`preserve_thinking` never sent** [C]; the card recommends it for multi-turn and cache use [V].
- **Volatile block in the final user message, dropped on replay** [C]: guarantees a cache divergence every turn on a model that resumes only from checkpoints.
- **Splash `--max-cache-disk 0` "for privacy"** [C]: the data stays on the hub; outdated under the corrected goal (keep purge rules).
- **Adult written reply ceiling 1,536 tokens** [C] against the card's 32,768 output guidance [V]: long code or essays will hit `finish_reason=length`. Rule 5 forbids a length cap; a runaway backstop this low behaves like one. Count `length` finishes before changing.
- **Home's sampling record for the Qwen3.6 entry** (min_p 0.05, DRY, XTC) versus the card (min_p 0, presence 1.5) [C]: already flagged in the looping report; still unresolved.

## Rule conflicts

Rule 4's history-sizing half (outdated, context rot); rule 1 as the program index reads it (too broad); SPLASH-DISK-01 and the earlier "keep `--persistent-cache` off" advice (outdated under the corrected goal). Rule 11 keeps vllm-metal a watch item; fine on merit today.

## Not verified

Splash flags for draft block length, logprobs and `preserve_thinking` passthrough were not checked. KV per token for Qwen3.6 is computed from the card, not measured. Whether `max_tokens` 1,536 includes thinking tokens on Splash was not checked. Most technique numbers are preprints or vendor claims.

## Sources

- https://huggingface.co/Qwen/Qwen3.6-35B-A3B
- https://github.com/NVIDIA/RULER
- https://arxiv.org/pdf/2505.09388
- https://research.trychroma.com/context-rot
- https://arxiv.org/abs/2508.21433
- https://arxiv.org/html/2511.10523v1
- https://www.alphaxiv.org/abs/2606.09900v1
- https://arxiv.org/pdf/2603.04814.pdf
- https://github.com/ggml-org/llama.cpp/issues/20225
- https://github.com/ggml-org/llama.cpp/issues/22746
- https://github.com/Incept5/gemma4-benchmark
- https://arxiv.org/html/2508.13141v1
- https://arxiv.org/abs/2606.23181
- https://arxiv.org/pdf/2604.05164
- https://proceedings.iclr.cc/paper_files/paper/2026/hash/98257285340854262185500e59bc0f28-Abstract-Conference.html
- https://arxiv.org/html/2604.02029v1
- https://arxiv.org/html/2602.06036v2
- https://arxiv.org/html/2602.16052v1
- https://arxiv.org/abs/2506.20675
- https://sources.debian.org/src/llama.cpp/8064%2Bdfsg-1/docs/speculative.md
- https://theregister.com/ai-and-ml/2026/06/11/googles-diffusiongemma-uses-diffusion-tech-to-speed-text-generation/5254406
- https://arxiv.org/html/2506.13681v2
- https://vllm.ai/blog/2026-09-22-vllm-metal-v0-28-0
- https://unsloth.ai/docs/models/qwen3.5/gguf-benchmarks
- https://www.blog.google/innovation-and-ai/technology/developers-tools/quantization-aware-training-gemma-4/
- https://arxiv.org/html/2510.13999v2
- https://arxiv.org/html/2406.15927v1
- https://arxiv.org/html/2603.21172v1
