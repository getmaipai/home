# Looping in every sense: independent research (2026-12-02)

Read-only. Own web searches plus code reading in this worktree, the Stack checkout and the installed Splash 1.7.0. Nothing run. Tags: (peer-reviewed) accepted at a venue; (vendor) authors' or publisher's own numbers, including arXiv preprints; (secondary) blogs, issues, surveys; (measured) an independent group measured it; (code) read here. RULES.md and the two earlier reports were treated as claims to test; conflicts are in their own section.

## Bottom line

- **The best loop backstop is a repetition stop in the engine, not a token ceiling.** vLLM ships one (`repetition_detection`, n-gram size range plus a repeat count, ends with its own finish reason). Splash has nothing like it. Paired with a salvage step (retry with a new seed, or force end-of-thinking and answer), it would let the 1,536-token adult reply ceiling rise, which is what rule 5 actually asks for.
- **DRY is now a measured fix, not folklore.** The DRY paper (Aug 2026) reports loop rate roughly halved on 4-bit AWQ 70B and 120B models with MT-Bench, MMLU and GSM8K held, while standard penalties lost ground (vendor). Raising repetition penalty to 1.30 broke code on one model in another paper (vendor). Splash lacks DRY; since Splash is a Stack component, adding it is our own task.
- **New code finding: two sampling records for the chat model disagree.** Home's catalog gives `qwen3-6-35b-a3b-ud-q4-k-xl` the old global set (DRY 0.8, XTC 0.5, min_p 0.05, temperature 0.7, `modelCatalog.ts:36-51, 309-311`), and Home sends it (`llm.ts:446`). The Stack's record says the card's 0.7, 0.8, 20, presence 1.5. Splash 1.7.0 accepts no DRY or XTC fields (`frontend.py` field table). So either the Stack silently replaces Home's values or something is dropped. One of the two records is wrong (code).
- **Paraphrase loops beat every sampler.** A Qwen3.8-27B report describes 20k to 50k token thinking loops where penalties did nothing because each pass used new tokens (secondary). Only a thinking budget, or a similarity check, catches those.
- **Loops that improve answers need an outside check.** This holds, with one update: an April 2026 study says prompt-based self-repair works at 8B when it gets execution feedback (vendor). Self-critique without a test still hurts small models.

## 1. Degenerate repetition loops

**Causes.**
- Greedy or near-greedy decoding: Qwen's cards warn it causes endless repetition (vendor). Our judge at temperature 0.1 with schema output is this case.
- Quantization and pruning: the DRY paper tested under 4-bit AWQ because quantization noise raises repetition (vendor); RePAIR finds pruned models fall into a small recurrent set of contexts (vendor).
- Long enumeration and unrecallable facts: loops in 7 of 8 generations on long factual lists (vendor). This is the family-hub risk: lists, recipes, schedules.
- Code: DeRep claims 88.3% less repetition than greedy across 19 code models (secondary).
- MoE routing, speculative decoding: no study measures loop rate from either.

**Fixes, 2026 state.**

| Fix | Evidence | llama.cpp | MLX-LM | vLLM | Splash 1.7.0 |
|---|---|---|---|---|---|
| Presence, frequency, repetition penalty | Hurts text that must repeat (tables, code, names) | yes | yes, window 20 tokens by default | yes | yes, window unknown |
| min-p | Mild | yes | yes | yes | yes |
| DRY | Loop rate about halved, quality held (vendor) | yes, off by default | no (custom processor) | no | no |
| XTC | Variety, not loops | yes | yes | no | no |
| top-n-sigma | Stability at high temperature | yes | no | no | no |
| N-gram repetition stop | Ends early with a distinct reason | no | no | yes (v0.17+) | no |
| Token-level repair at loop onset (RePAIR) | Replace a few tokens at onset (vendor) | no | no | no | no |
| Weight edits (one neuron) | 46 to 12 loops of 384, Gemma only (vendor) | n/a | n/a | n/a | n/a |

Two lessons from vLLM's issues (secondary): its stop ends the whole request, discarding the answer when only the thinking looped (52673), and a downstream user treated the `repetition` finish as success and never retried (docling 5592). Ours should salvage and count.

MLX-LM's penalties look back only 20 tokens by default (code, upstream `sample_utils.py`). If Splash's native penalty table works the same way, presence 1.5 does nothing against a paragraph that repeats every 200 tokens. Worth one read of the Stack's Splash source.

**Fit and cost.** Engine-level, reads tokens not meaning, no data leaves. Cost is engineering time in the Stack and a bench run. Bench: the earlier report's loop probe set (long tables, long code, long lists, schema strings, 60k tool sessions) plus a long-enumeration slice and a paraphrase metric (embedding similarity of consecutive 200-token spans), scored on repeated 20-gram share, `length` finishes and the new repetition finish. Quality guard: CHAT-AB-01 written chat and the coding bench, 3 repeats.

## 2. Thinking runaway and overthinking

**What is known (vendor unless marked).** Returns shrink at larger budgets, and models abandon answers that were already right (2604.10739). AdapThink saw a small model reach the answer, then spend 2,613 tokens re-checking, five times what it needed. Fixes fall in three groups: fixed budgets with forced end (s1 budget forcing, llama.cpp `--reasoning-budget`, vLLM, Splash); early exit at "Wait"-style transitions when confidence is high (DEER, NEAT on neuron signals, AlphaOne replacing "wait" with end-of-thinking); per-question adaptive budgets (Conformal Thinking, AdapThink). A 2026 Pareto comparison (2610.13570) finds no single winner; the best stop depends on the budget.

**Engines.** Splash 1.7.0 has an engine thinking budget with forced end tokens (code, `protocol.py:873-890`). vLLM injects "Reasoning budget exceeded, need to answer." before `</think>` (secondary); a llama.cpp fork adds a soft warning before the cutoff. SGLang had a bug where Qwen3.6's end-of-thinking IDs were wrong (151668 versus 248068/248069), so the budget never fired (secondary). llama.cpp builds after April 2026 turned a default budget on silently and caused hangs (secondary).

**Qwen.** Cards: no greedy; presence 1.5 for general thinking and instruct; 0.0 for precise coding (vendor). No official adaptive budget.

**Fit.** Budget forcing already exists. Missing: proof the budget fires for each Qwen3.6 and 3.8 tokenizer, a wrap-up message before the hard cut, and a thinking-only repetition breaker. Confidence-based early exit needs per-token entropy from the engine; research grade, skip for now. Bench: thinking tokens against budget per model, answer accuracy at 512, 2,000, 4,000 on the coding bench and a reasoning slice.

## 3. Agent loops

**What harnesses do.** OpenHands' StuckDetector catches five patterns: repeated action plus observation, repeated action plus error, monologue (the agent talks to itself without acting), alternating A/B actions, and context-window error loops (secondary, issue text). Its weakness: a model that rewrites its thought text slips past (OpenHands issue 6277). OpenCode routes three identical calls to a permission prompt, and a v2 release parsed the setting but never produced it (secondary). A 2026 harness survey says Claude Code and Codex ship no automated stuck detection beyond step and permission limits (secondary, unverified). The fingerprint pattern: hash tool name plus arguments, keep a window of 20 calls, warn at 3 (secondary). Every guide keeps a hard step cap because detectors miss calls that differ but make no progress.

**Ralph and verify-fix loops.** Same prompt, fresh context each pass, state in files, stop when tests pass (secondary). Known failure: tests pass, feature still wrong. For small local models the fresh context helps: short passes are where 4-bit dense models hold tool-call format.

**Fit.** Local cost is wall time and the Max lease, not money. The gap in our harnesses is progress, not identity: pi-lane blocks the third identical call and watches for silence, so a model that alternates two edits, or busily repeats text, runs to 50 steps. Bench: replay pi-lane transcripts and count steps after the last test-count improvement.

## 4. Iterative improvement loops

- **Self-refine without an oracle:** hurts small models; CoCoS measured Self-Refine at minus 5.6% without a teacher (peer-reviewed, EMNLP Findings 2025). Over-correction (right to wrong) is the mechanism.
- **Generate, test, repair:** works, including prompt-only at 8B with execution feedback (vendor, 2604.10508). Best fit for coding and for any task with a schema or quote check.
- **Tree and MCTS search:** multiplies compute by branch count; on a single Mac it competes with live chat. Background only.
- **Evolutionary (AlphaEvolve-style):** ShinkaEvolve beat AlphaEvolve's circle packing in under 150 evaluations (peer-reviewed, ICLR 2026); CodeEvolve with open Qwen3-Coder-30B beat AlphaEvolve's score on two packing instances (vendor). A counter-paper finds simple baselines competitive (vendor). Fit: offline tuning of Stack kernels or prompts with a measurable score, never live turns.
- **Looped and recurrent-depth models:** Ouro 1.4B and 2.6B loop one block up to 4 times; mlx-community has 4-bit conversions, but a thread reports "No MLX support of model type ouro", evals are math and science only, the license is research-only (vendor, secondary). Looped models may help compositional tool calling (2608.18171, vendor). Not a fit yet: no chat tuning, no family-safe post-training.

## 5. Learning loops

- **Tools:** mlx-lm-lora does GRPO, GSPO, Dr. GRPO and DAPO on Apple silicon; mlxrl and mlx-rl add GRPO with verifiable rewards, and note the compute is mostly rollouts (vendor docs). No packaged rejection-sampling recipe; it is a short script: sample N, keep what the verifier passes, LoRA SFT.
- **Best targets:** verifiable formats. Tool-call shape, JSON schema validity, the judge's labels on synthetic probes, coding tasks with tests.
- **Privacy, the real problem:** training on household chat bakes it into weights. "Forget" (an exact command in rule 1) then cannot be honored without retraining, and a child's turns would sit in an adapter every adult's model loads. Train on synthetic and verifiable data only; if household data is ever used, it needs consent, per-person exclusion, no minors, and an adapter rebuild on every forget.
- **Cost:** rollouts on the Max lease or idle hours; one LoRA run on a 4B judge is hours, not days (estimate).
- **Bench:** `judge-eval.ts` before and after, on a held-out synthetic set, plus the loop probe set so tuning does not add loops.

## Where the rules and earlier reports look wrong or outdated

- **Rule 5 (no length cap) is right; the 1,536 reply ceiling works against it.** It is called a runaway backstop, but a long table or code file is a legitimate answer past 1,536 tokens. A repetition stop is the backstop that fits rule 5. Recommend raising the ceiling once the stop exists.
- **Rule 2 (engine's native feature) favors the engine fix.** A Home-side stream scanner would duplicate what the engine should own. If Splash will not take it soon, a Stack-side guard is an acceptable bridge; Home should not grow one.
- **Rule 1 does not apply** to loop stops: they read token patterns in the model's own output, not the person's wording. AlphaOne-style "replace wait" is a word list on model output; skip it on quality grounds, not rule grounds.
- **Rule 3 is right and currently unmet for the chat model**: the two disagreeing records mean nobody can say which sampling was measured.
- **Earlier report, "ask DRY upstream":** Splash is a Stack component, so it is our own work.
- **Earlier report, "presence 1.5 protects chat":** only if Splash's penalty window is long. Unchecked.
- **Earlier report, "self-correction hurts small models":** true without feedback, outdated with execution feedback at 8B.

## Ranked: what to try

1. **Count first.** Log per turn, as numbers only: finish reason, reply tokens over ceiling, thinking tokens over budget, repeated 20-gram share. Cheap; every later item needs it.
2. **Settle the chat model's sampling.** Find which record the Stack applies, delete the other, read Splash's penalty window.
3. **Repetition stop in Splash** (n-gram range, count 3, its own finish reason), with salvage: in thinking, force end-of-thinking and answer; in the reply, retry once with a new seed. Then raise the adult ceiling.
4. **DRY in Splash**, A/B against presence 1.5 on chat and against 0.0 on coding, on CHAT-AB-01, the coding bench and the probe set, 3 repeats.
5. **Thinking budget proof and wrap-up message** for every Qwen3.6 and 3.8 model, including Max.
6. **Progress-aware stuck detector** for pi-lane and Home's coding and project runners: OpenHands' five patterns on tool name plus arguments (not thoughts), and stop after N steps with no new passing test.
7. **Fresh-context verify-fix loop** for the coding lane, test as exit, capped passes.
8. **Offline RFT or GRPO LoRA for the 4B judge** on synthetic, verifiable data with mlx-lm-lora. Watch only: Ouro-style looped models, evolutionary search for Stack tuning.

## What we probably already have (quick grep, code)

- Reply ceiling as runaway backstop (`turnMachine/contract.ts:160`, `nodes/model.ts:216`); deadlines (`turnMachine/deadline.ts`, `budget.ts`); REP-01 cross-turn guard (`guards.ts:76`).
- 12-search cap; judge retry at a larger ceiling (`llm.ts`).
- OpenCode permission rounds capped at 3 (`codingOpencode.ts:89`); project runner wall-clock ceiling, cut tool steps never repeated (`projects/runner.ts:109, 130`); pi-lane step, token, identical-call and quiet guards.
- Splash thinking budget with forced end tokens.
- Missing: in-generation repetition stop, DRY in the live engine, progress-based agent detection, loop counts in logs.

## Not verified

Nothing run. Claude Code and Codex internals come from a survey. Which sampling record wins at runtime, and Splash's penalty window, were not traced.

## Sources

https://arxiv.org/abs/2608.22761 , https://arxiv.org/abs/2606.13705 , https://arxiv.org/pdf/2608.26676 , https://pith.science/paper/2504.12608 , https://docs.vllm.ai/en/latest/api/vllm/sampling_params/ , https://github.com/vllm-project/vllm/issues/52673 , https://github.com/docling-project/docling/issues/5592 , https://github.com/ml-explore/mlx-lm/blob/main/mlx_lm/sample_utils.py , https://zread.ai/ggml-org/llama.cpp/21-sampling-and-grammar-constraints , https://huggingface.co/Qwen/Qwen3.6-35B-A3B , https://huggingface.co/Qwen/Qwen3.8-27B/discussions/178 , https://github.com/sgl-project/sglang/issues/25536 , https://github.com/antoinezambelli/forge/issues/54 , https://arxiv.org/pdf/2604.10739 , https://arxiv.org/pdf/2610.13570 , https://aclanthology.org/2026.findings-acl.477.pdf , https://arxiv.org/pdf/2602.03814 , https://github.com/OpenHands/software-agent-sdk/issues/6277 , https://github.com/anomalyco/opencode/issues/66693 , https://arxiv.org/pdf/2609.00006 , https://agentpatterns.ai/observability/loop-detection/ , https://www.dreamhost.com/blog/ralph-wiggum/ , https://arxiv.org/html/2505.23060v3 , https://arxiv.org/html/2604.10508v1 , https://arxiv.org/pdf/2509.19349 , https://arxiv.org/pdf/2510.14150 , https://arxiv.org/pdf/2602.16805 , https://arxiv.org/html/2510.25741v5 , https://arxiv.org/pdf/2608.18171 , https://huggingface.co/mlx-community/Ouro-2.6B-Thinking-4bit/discussions/1 , https://pypi.org/project/mlx-lm-lora/ , https://github.com/inductiveML/mlxrl , https://github.com/Cargo-Cult-Research/mlx-rl
