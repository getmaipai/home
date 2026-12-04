# Local model review: what runs, what changed outside, what to do next (2026-12-02)

Read-only review. Nothing was edited, committed or switched. Sources: Home worktree docs and `RULES.md`, the Stack checkout at `fd695e0e`, the private lineup note, and the running processes on the Mac Studio (`ps`, read only). Web findings are marked by strength: (vendor) is a publisher's own number, (secondary) is a blog or guide, (measured here) is from our own docs.

## Bottom line

The setup is already close to the best public practice for this machine: a mixture-of-experts chat model on Splash with a trained draft, a small resident judge, and a big model on a lease. The cheapest real gain is an engine pin bump: the chat engine runs Splash 1.7.0 and 1.7.5 shipped today with five releases of prefix-cache, decode and tool-call work that target our known weak spots. After that, the best returns are in the judge (its recorded quality numbers are poor and it doubles as Reduced chat), in making Boost chat an option flip instead of a model swap, and in vetting one new model (Inkling 2 Mini). A chat router or cascade is not worth building and would collide with rule 1.

## Part 1: what we run

Hardware: Mac Studio, Apple M5 Max, 40 GPU cores, 128 GB. Sizing profile `p128`.

| Role | Model and file | Engine | Settings seen |
|---|---|---|---|
| Chat, Standard (live) | Huihui Qwen3.6-35B-A3B abliterated, Q4_K_M, 21.2 GB, plus DFlash2 draft (BF16, 1.05 GB) | Splash 1.7.0 | window 131,072; memory budget 39.7 GB; thinking budget 2,000; launch effort medium (Home sets thinking per request); SSD cache off; idle release off. Measured here: 149 tok/s, 399 ms first token on a 5.5k prompt, 21 to 23 GB |
| Chat, Boost | Qwen3.8-27B UD-Q4_K_M, thinking on (peak 22.2 GB, unverified) | catalog says llama-server; Splash in coding | A different model from Standard, so Boost is a swap |
| Chat, Max (lease) | Huihui Qwen3.8 Flash Next 177B abliterated v2, UD-IQ4_XS, 93.7 GB in three parts, plus draft | Splash | window pinned at 32,768; 70 to 74 GB resident, about 27 GB streamed from SSD; 81 tok/s; runs alone |
| Chat, Reduced | Qwen3-4B Q4_K_M (the judge process) | llama-server | entered only when a Max job is short of memory and the switch is on |
| Judge and Helper | Qwen3-4B Q4_K_M, 2.5 GB file, 5.7 GB resident | llama-server b12589 | `-c 40960`, flash attention, KV q8_0, `--cache-reuse 256`, one slot, 8 context checkpoints, reasoning off |
| Coding | Qwen3.8-27B UD-Q4_K_M plus DFlash2 draft (3.85 GB) | Splash 1.7.0 | temperature 1.0, top_p 0.95, top_k 20; thinking capped; loaded on demand |
| Picture reader | Qwen3-VL-4B Q4_K_M, Q8 projector | llama-server | window 8,192; 2,560 tokens per picture |
| Embed | nomic-embed-text v1.5 Q4_K_M | llama-server | window 2,048; KV q8_0 flags passed |
| Rerank | none | none | role declared, no model (STACK-RERANK-FILL-01) |

Chat sampling is the Qwen card's non-thinking set (temperature 0.7, top_p 0.8, top_k 20, presence penalty 1.5), stored per model with its source (rule 3). Engines on offer: `auto` (llama-server), `splash`, `omlx`, `mlx-serve`; oMLX stays behind the owner gate (tool names 58 of 70 against 65 of 70, one markup leak). The judge serves memory judging, titles, persona and reply-parity checks, quick reactions and reminder parsing. Tiers are the Stack's: Standard caps at 60% of the room, Boost at 85%, Max at the room plus what Reduced frees. Speculative decoding is already on for every Splash model through the paired draft; llama-server has an n-gram option that is off (STACK-SPEC-NGRAM-01, open).

Open measurement debts that bear on this review: JUDGE-QUALITY-01 (judge precision 33.3%, recall 40.0% against an older 66.7 and 100), MODEL-VET-02 (the live chat model has no CHAT-AB-01 record), TIER-EVAL-05 (Boost and Max chat undecided), STACK-EMBED-FLAGS-01 (369 against 498 sentences per second).

## Part 2: what changed outside

**Splash (the engine we run).** Releases 1.7.1 to 1.7.5 landed between 2026-11-22 and today (vendor notes):
- 1.7.1: new chats that share a system prompt and tools start 2.5 to 2.9 times faster; branches and regenerated replies reuse tokenized messages; up to eight concurrent requests (default four).
- 1.7.2: shared prompt part reused when volatile context changes; background requests gain priority after 10 seconds; an optional persistent cache.
- 1.7.4: decode GPU time down up to 11% for Qwen3.6-35B-A3B on M5 Max; SSD writes down 68%; tool calls must match declared tools; unsupported strict schemas are rejected before generation.
- 1.7.5: a well-formed call to an unknown tool no longer ends the turn; streamed JSON tool arguments preserved; prefill scratch memory 215 to 303 MiB lower on all three of our models; `--cache-history-spacing`.
- 1.7.0, which we have, already stores recurrent state as INT8 (152.6 to 46.9 MiB) and checks draft trees and prompt-lookup candidates in one pass.

This matters because our measured correction (2026-11-12) found Splash 1.6.1 resumed only from the end of an earlier request or a 4,096-token checkpoint, and Home's prompt is not append-only.

**New open weights.**
- Inkling 2 Mini (Thinking Machines Lab, 2026-11-20, Apache-2.0): 26.4B looped mixture of experts, about 3.4B active, text and image in, about 20 GB. Vendor claims the lead among open models under 100B on agentic and search benches; its card ties Qwen3.8-27B on one index and admits long reasoning loops. Splash 1.7.2 runs it with a draft at up to 213 tok/s on an M5 Max (vendor, pre-release build). About a dozen abliterated builds exist, all days old, from small publishers, with self-reported numbers; none from the publisher we use today.
- Qwen4: only the hosted Qwen4-Max exists (2026-11-16). No open weights, no card, no date (secondary, several sources agree).
- Gemma 4 31B against Qwen3.6-35B-A3B: Qwen leads agentic benches (MCPMark 37.0 against 18.1, secondary); ToolFailBench has them level (78.47 against 78.12). No case to switch.
- Small models: Qwen3.5-4B leads Gemma 4 E4B on vendor knowledge scores; Gemma leads instruction following (IFEval 96.7 against 89.8) and is about 3 times faster in one comparison. No public judge or JSON head-to-head exists.
- Embeddings: Qwen3-Embedding-0.6B (Apache-2.0, about 1.5 GB) and EmbeddingGemma-300M are the quality picks over nomic v1.5 (secondary).

**Engines on Apple silicon.** The most transparent public harness has llama.cpp with multi-token prediction at about 105 tok/s on the 35B against 85 for MLX; other sources claim the reverse. Our Splash figure (149 tok/s, measured here) beats both. llama.cpp reached 1.0 in mid November with `draft-mtp` (draft tokens from the main model's own heads); gains of about 1.5 times are reported on a 27B (secondary), with loader failures on some November head files.

**KV precision.** q8_0 is near lossless on Qwen (KL under 0.04) but not on Gemma 4 (0.108 to 0.377); q4_0 damage lands on tool calling and long documents (one benchmark).

**Test-time compute.** Recent papers agree on one caution: voting over several samples can hurt small models, and it helps only behind a gate or with a verifier. Our own coding bench found the same shape (thinking capped at 2,000 tokens scored 10 of 10; uncapped lost 3 of 10).

**Routers and cascades.** A 2026 study found a router that picks before generating beat cascades on four of five datasets, mostly by not paying for the small model first; raw token confidence needs calibration.

**Structured output.** Engine-side constrained decoding (llguidance in llama.cpp, Splash's schema path) costs microseconds per token and rejects unsupported schemas instead of ignoring them. Constraints can change the answer, so reasoning goes first and the constraint applies to the final value.

**Distillation.** Small "decision model" adapters on Qwen3.5-4B exist; evidence is vendor only. Watch, no action.

## Part 3: ranked suggestions

**1. Move both Splash pins from 1.7.0 to 1.7.5.**
Gain: faster first token on new chats and diverged turns (vendor 2.5 to 2.9 times), up to 11% less decode GPU time on the 35B, sturdier tool calls. Cost: no memory; one engine restart. Risk: 1.7.4 now enforces declared tools and rejects unsupported strict schemas, which could turn a quiet mismatch into a refusal; six releases in four weeks from one vendor. Test: engine contract suite, `engine-resume-probe.ts` on the diverging case, first-call `cache_n` on real turns, then CHAT-AB-01 against 1.7.0. Area: Stack engine rows and installer hash. Keep `--persistent-cache` off: it would keep conversation prefixes on disk across restarts, against the privacy row in SPLASH-CHAT-01.

**2. Fix the judge by measurement, then by structure.**
Gain: memory capture (337 live turns yielded 4 memories) and a better Reduced chat, since both are this model. Steps: finish JUDGE-QUALITY-01 with Qwen3-4B, Qwen3.5-4B and Gemma 4 E4B; send judge verdicts through the engine's JSON-schema output; for memory writes only, sample twice and store on agreement. Cost: about the same 3 to 6 GB; double sampling costs background time only. Risk: a Gemma judge must run with full-precision KV; a new Reduced model must pass the tool-template check that the earlier 4B candidates failed. Test: `judge-eval.ts`, the TIER-EVAL-01 probe, INSTANT-03 rows. Area: Stack catalog and pack, Home judge prompts. Rule 2 requires the schema be the engine's own, not a Home parser.

**3. Make Boost chat the resident 35B with thinking on.**
Gain: Boost becomes an option switch with no load, at about 149 tok/s, instead of a swap to a dense 27B. Frees a 22 GB peak. Cost: none. Risk: the 27B may reason better; that is the measurement. Test: TIER-EVAL-05 rows for both, CHAT-AB-01 with thinking on, thinking budgets of 2,000 and 4,000. Area: Stack `tierCandidates.json`. Not verified: which engine serves Boost chat today.

**4. Vet Inkling 2 Mini as a Standard or Boost candidate.**
Gain: possibly faster decode and stronger tool use, and pictures read in the chat process, which would remove the separate picture-reader hop. Cost: about 20 GB, the same class as today. Risk: two weeks old; reasoning loops; uncensored chat is a hard requirement and the abliterated builds are unproven; draft pairing with an abliterated file is untested. Test: side Splash process off the live hub, MODEL-VET-01, CHAT-AB-01, tool benches, a refusal probe. Area: Stack catalog and a pack. Decision is the owner's after numbers (rules 3, 8, 13).

**5. Re-measure the Max chat window on 1.7.5.**
Gain: Flash Next is pinned at 32,768 tokens because that is what was measured; 1.7.3 to 1.7.5 cut memory for long conversations and prefill. A 64k window would help long coding sessions. Cost: about 8 KB per token by our own estimate, so roughly 0.3 GB for the step. Risk: Max runs alone near the machine's limit. Test: load at 65,536 in a quiet window, record peak after long replies. Area: Stack pin field `launch.contextLength`. Rule 4 says a chat engine is not launched below what the machine can hold, so the 32k pin is a standing tension worth closing.

**6. Treat precision as a per-model field, and test a larger 35B file.**
Gain: tool-call fidelity. With 128 GB, a Q6 or Q8 file of the same 35B fits easily (about 29 to 37 GB), and only 3B parameters are read per token, so the speed cost should be modest. Also record KV type per model (never q4_0; full precision for any Gemma), and stop passing KV quant flags to the embed role. Cost: 8 to 16 GB for the larger file. Risk: the draft may accept fewer tokens against different weights. Test: tool benches and CHAT-AB-01 at each precision, STACK-EMBED-FLAGS-01. Area: Stack packs and `engineArgs.ts` (rule E7).

**7. Trial the chat model as its own judge at background priority.**
Gain: better judgments from a 35B, and 5.7 GB less resident. Splash now takes up to eight requests and ages background ones. Cost: judge work shares the chat GPU. Risk: slower first token while a judge call runs; the 4B must still load for Reduced. Test: `judge-eval.ts` on the 35B, chat first-token time under judge load. Area: Stack roles. Run only after item 2 gives a baseline.

**8. Bring the fallback engine forward for other installs.**
Gain: machines that cannot run Splash get the shipped 8B on llama-server at about 26 tok/s class speeds; llama.cpp 1.x with `draft-mtp` or the n-gram option may give about 1.5 times. Cost: none to small. Risk: earlier work found a draft does not combine with a projector; head files are fragile. Test: `llama-bench` plus CHAT-AB-01 on the pinned build. Area: Stack engine pin, STACK-SPEC-NGRAM-01.

**9. Fill the rerank role, then consider a better embedder.**
Gain: memory recall that does not lean on cosine floors and name boosts. Cost: about 1.2 GB for a reranker; a new embedder means re-embedding every stored vector. Risk: migration is a risky surface. Test: the LongMemEval and LoCoMo scripts already in the bench folder. Area: Stack catalog, Home memory.

**10. Do not build a chat router, a cascade, or an automatic think-harder gate.**
At 399 ms to first token and 149 tok/s there is little left for a small model to save, and the research favors neither cascade nor ungated extra thinking. A classifier that reads wording to pick a model or a thinking level is the pattern rule 1 forbids for tools and search. Keep thinking as the person's choice and the model's own budget.

## Rule conflicts and cautions

- Rule 1: item 10's rejected ideas. Rule 2: item 2 must use engine-native schemas. Rule 4: item 5. Rule 11: every engine or model change goes through the Stack's pins and tests. Rule 13: no claim above is accepted without CHAT-AB-01.
- Rules 0 and 8: any new model needs a minors record before a child or teen can reach it; thinking stays off for those roles by default.
- Engine boundary E1, E2, E7: all of this is Stack work. Home changes only where judge prompts live.
- Standing owner gates: no live engine switch without the owner's word; uncensored chat is required; household picks are never written into repo defaults.

## Not verified

Splash 1.7.1 to 1.7.5 numbers are the vendor's. No bench was run for this review. Whether the llama-server fallback keeps an uncensored model when Splash fails was not checked. Inkling figures are publisher or secondary. Several web sources were low quality and are cited only where two or more agreed.

## Sources

- https://github.com/incoai/splash/releases
- https://thinkingmachines.ai/model-card/inkling-2-mini/
- https://thinkingmachines.ai/news/inkling-2-mini/
- https://github.com/stared/benching-local-llms-on-apple-silicon
- https://github.com/ggml-org/llama.cpp/blob/master/docs/speculative.md
- https://localbench.substack.com/p/kv-cache-quantization-benchmark
- https://arxiv.org/pdf/2611.11201
- https://arxiv.org/pdf/2611.06606
- https://arxiv.org/abs/2605.06350
- https://arxiv.org/abs/2605.18796
- https://arxiv.org/pdf/2607.04686
- https://arxiv.org/pdf/2501.10868
- https://github.com/guidance-ai/llguidance
- https://regolo.ai/gemma-4-31b-vs-qwen3-6-35b-a3b-when-to-use-which/
- https://ai.rs/ai-developer/gemma-4-vs-qwen-3-5-vs-llama-4-compared
- https://felloai.com/qwen-4/
- https://www.abliteratedmodels.org/inkling-2-mini-abliterated/
