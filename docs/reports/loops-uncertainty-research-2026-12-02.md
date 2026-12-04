# Loops, knowing what it does not know, and research: what to try (2026-12-02)

Read-only research; nothing was edited or run. Strength tags: (vendor) a publisher's or author's own number, (secondary) a blog or summary, (measured) an independent study, (code) read in this worktree. Paper numbers are the authors' own, so (vendor), unless a second group measured them.

## Bottom line

- **"Jev" is a real, named thing.** Jev is TypeSafe AI's "System One" decision model, announced 2026-09-15. It writes no text. It answers typed questions (Choice, Score, and yes/no, which they call Noul) with a probability per option. It is hosted only, so it fails our privacy promise. Open local copies of the idea exist (JevStyle, AgentDecision). The earlier review's line about "decision model adapters" was this. I am fairly sure this is what Jesse meant; JEPA and GEPA are covered below in case it was not.
- **Loops help only when the check is outside the model.** A test that passes, a quote that is in the page, a schema that validates. A small model critiquing its own answer usually makes it worse.
- **Home already has more research machinery than the question assumes** (code): research rounds, per-page notes with a quote check, a claim check and a fabrication guard. The gaps are a weak claim judge, no parallel sub-questions, a 75-second ceiling, and no signal for "the model is unsure".
- **The first step is a measurement, not a feature:** the ChatGPT export records when ChatGPT searched. That is a free label set for "should have searched".

## 1. Looping

| Kind | Evidence | Fit for us |
|---|---|---|
| Prompted self-refine (answer, critique, revise) | Qwen2.5-1.5B fell from 43.8% to 38.2% on code; GPT-4o-mini lost 9.1 points on GSM8K after three passes; hints gave small models only 4.4% (vendor, four papers agree) | Do not add to chat |
| Verify with a strong or external checker | Small models self-correct only with a strong verifier; a weak one triggers fixes at the wrong time (vendor) | Yes, where a mechanical check exists |
| Best-of-n and voting | Can hurt small models; verification can need 8 times the compute to match plain voting (vendor) | Only behind a gate, background work only |
| Ralph loop (same prompt, fresh context each pass, state in files, stop when an outside check passes) | Practice reports only (secondary); high token cost | Coding lane only; `pi-lane` already has repair and self-audit rounds |
| Looped-depth models | Inkling 2 Mini runs its middle 12 layers three times, a fixed count, not adaptive; the card does not offer fewer passes (vendor) | A model property, nothing to build |
| Agent loop guards | Fingerprint tool name plus arguments, warn at three identical calls, hard step cap (secondary) | Research rounds already cap at 12 searches and tell the model what was searched (code) |

Two cautions from the Inkling card (vendor): it "sometimes became stuck in long reasoning loops", and it is "more likely to state wrong information confidently" than its larger sibling. The second works against the second goal, even though its search scores lead its table (BrowseComp 79.0%, DeepSearchQA 85.3%).

Home already uses the good kind of loop (code): the spelling retry for words in pictures (W4), the note quote check, the claim check.

## 2. Self-improvement without retraining

- **GEPA (prompt evolution by reflection).** ICLR 2026 oral. A reflection model reads failures and rewrites the prompt; candidates are kept on a Pareto front. On Qwen3 8B: plus 6% on average over six tasks, up to 20% over GRPO with up to 35 times fewer rollouts (vendor). A project showcase cut malformed JSON on gemma-3-12b from 40% to under 3% (vendor). No independent local replication found. Fit: good. The reflector can be the Max model on a lease, offline, so nothing leaves the home.
- **Evolving context (ACE, Dynamic Cheatsheet, ReasoningBank).** A playbook of lessons grows from wins and failures. ACE reports plus 17.1% on AppWorld (secondary) and degrades without reliable feedback (vendor). Fit: partial. Rule 6a forbids stored text, URLs and titles next to activity, so a "what worked" ledger must be per-person memory or counts only.
- **Sleep-time compute.** Do reading and consolidation while idle. The original paper claims about 5 times less test-time compute at equal accuracy (secondary). Fit: good; the hub is idle most of the day.
- **Cheap fine-tuning on Apple silicon.** `mlx-lm-lora` and `mlxsmith` (alpha) do LoRA, preference tuning, GRPO and teacher distillation locally (vendor docs). Abstain-R1 trained a 3B model to decline unanswerable questions about as well as far larger ones (vendor). No head-to-head for a judge trained on its own household's data.
- **Self-play.** Nothing usable found.

## 3. Knowing what it does not know

- **Reasoning makes abstention worse.** AbstentionBench (20 models): reasoning tuning degrades abstention by 24% on average (measured, cited by later papers). Turning thinking up will not make the model admit ignorance.
- **Simple signals match complex pipelines.** A comparison of 35 adaptive-retrieval and uncertainty methods on six datasets found plain uncertainty estimates as good as the newer pipelines and cheaper (measured, ACL 2025).
- **Verbalized uncertainty inside reasoning is the strongest single trigger** in one 2026 study: 71.2 F1 on MuSiQue with 1.8 retrievals against 65.4 with 3.4 (vendor).
- **Semantic entropy probes** read uncertainty from hidden states in one pass, avoiding 5 to 10 extra samples (vendor; tested on 70B models). They need hidden-state access our engines do not give.
- **Predicting whether a search will help is hard.** SearchHorizonBench: search gain varies by 21.4 points and history explains under 2% of it (vendor).

**Doing it without a wording classifier.** Rule 1 already has the right shape: the model's own tool call is the "I do not know" signal, and a learned score may rescue a turn that answered with no call. Today that score comes from an embedding of the message (code: `searchAssist/`). Signals that read the model's state instead of the person's words:

1. Agreement between two short answers. If they disagree on the fact, the model is unsure. This is semantic entropy at its cheapest.
2. Token probability at the decision point, if the engine returns logprobs. Not verified for Splash; Home uses none today (code).
3. A decision model asked "is this answer supported by what the model was given", returning a probability.

All three are numbers with no text, so they fit the shadow-then-rescue exception. Whether a sampled-agreement score counts as "a learned or embedding signal" under rule 1 is the architect's call.

## 4. Researching and merging

**Have (code):** one search tool with two scopes, the offline library (Kiwix) and the web; Home reads the top pages itself (rule 7); Thinking and Max raise the rounds, up to 12 searches and 40 pages, 4 pages per search, capped at 35 and 75 seconds; the light model writes notes per page and drops any note whose quote is not in the page; a claim check sends sentences to the judge; a guard marks names found in no source "(not in the sources)"; the answer instruction asks that source disagreement be stated.

**Gaps:**
- The claim judge is the 4B whose recorded precision is 33%. Grounding specialists exist: MiniCheck (770M, matches GPT-4 on its bench; a 7B version), ThinknCheck (1B, reasons first), and decision models (vendor). Licenses need checking.
- No planner that splits a question and runs sub-searches in parallel. `PROJECT-DEEP-01` says "one loop, no subagents" and is unbuilt.
- No run longer than 75 seconds. Real deep research is a background job with a result card.
- Disagreement between sources is a prompt line, not a step.

**Outside patterns:**
- Local Deep Research (MIT): the model picks engines per query. It reports 95.7% on SimpleQA (287 of 300) and 77% on xbench-DeepSearch with Qwen3.6-27B (vendor; cloud search, small samples, possible contamination, by its own caveats). Runs take 1 to 30 minutes. Rule 11 bars adopting it; the shape is what matters.
- Marco DeepResearch: verification at three stages; the model re-checks its own candidate answers under a tool-call budget and matches some 30B agents at about 8B (vendor).
- Tongyi DeepResearch 30B-A3B (Apache-2.0, same shape as our chat model, about 18 to 22 GB): still the only open research-tuned checkpoint, no successor (secondary). A candidate research worker, not a chat model.

## 5. Speed: new items only

- **Kapitsa** (Nace AI, Apache-2.0, released 2026-11-30): tree speculative decoding; claims 351 tok/s on the 35B on an M5 Max against 281 for Splash (vendor, one article; the repo's model list does not show that model). Rule 11 means the Stack would have to pin and test it.
- **SiliconBench** (NeurIPS 2026): of nine Apple silicon engines, only three passed every output-fidelity gate (secondary). Any engine speed claim needs a fidelity check beside it.
- **KV cache compression:** SnapKV and ExpectedAttention gave 1.26 to 1.75 times on Apple silicon, more than on a desktop GPU (vendor, one paper). Not in our engines.
- **Speculative tool execution:** start likely tool calls while the model is still writing. PASTE reports 48.5% less task time (vendor); others 18 to 45%.
- **One prompt for many judge questions:** same accuracy, 1.6 times faster (vendor).
- **Decision models for judge calls:** 0.15 to 0.2 seconds on an M1 Max in MLX (vendor) against seconds of generation.
- **DiffusionGemma** (26B, Apache-2.0): 1,000 tok/s on a data-center GPU, lower quality than Gemma 4, no MLX support (vendor, secondary). Watch only.

## 6. Other new approaches

**Jev and decision models.** JevStyle (Apache-2.0, built on Qwen3.5, 0.8B and 2B, MLX builds, 0.5 to 1.3 GB) scores each option from the yes and no logits, then a fitted temperature. Maintainer's numbers: 74.9% on JevBench for the 2B against 86.6% for hosted Jev; a plain TF-IDF classifier beat the 0.8B on one six-intent test (vendor, stated on its own page). The GGUF build needs its own scorer; stock llama.cpp cannot produce the scores. JevAgentHarness (university and Google authors): 4B decision models made agents 81 to 89% cheaper and up to 2.5 times faster, but delegating tool choice without a fitted threshold cost 19 points of success; its weights are non-commercial (vendor). "JEV-as-a-Judge": accept when confident, escalate when unsure; 0.9 points above a frontier judge at 41% of the cost; weak where the verdict must be derived (math, code, logic) (vendor). A controlled study found backbone size matters more than the head: 4B adds 11 points on unseen sources over 0.6B (vendor).

Fit: good for the judge role (memory worth keeping, claim supported, reply parity, page kind). Forbidden as a tool or search chooser on the person's wording (rule 1), except as the score in the existing rescue. Hosted Jev and Jevstiller (a cache that still sends misses upstream) are out.

**JEPA.** LLM-JEPA is a training objective (ICLR 2026); StepJEPA and JEPA-Reasoner are 19M to 0.9B research models. Nothing to run.

**Code mode.** One tool runs a short script that chains calls, keeping intermediate data out of context (secondary). Fits rule 1's 16-tool ceiling; needs a sandbox and a design.

## Ranked: what to try first

Harness: the frozen 240 prompts of the gap design (180 text, 30 web, 30 vision) through `chat-ab-01.ts`.

1. **Add a search-decision stratum to the harness.** Goal: knows. The filter drops 2,912 turns because ChatGPT searched; sample those plus matched no-search turns, and score search recall and false searches for Standard, Boost and any candidate. Cost: small, harness only. Risk: ChatGPT over-searches, so the label is noisy; time-sensitive prompts have aged. Rules: 13 (held-out split, recorded search stand-in, 3 repeats, paired intervals).
2. **Judge bake-off with two specialist kinds.** Goals: research, knows. Add a grounding checker and a local decision model to `JUDGE-QUALITY-01`; use confidence to accept or escalate to the 35B. Test: `judge-eval.ts`, then unsupported-claim rate on the web stratum, calibrated on Jesse's 40 blind votes. Cost: 0.5 to 5 GB. Risk: vendor-only numbers; licenses; needs a scorer the Stack must own. Rules: 2, 11, E1 to E7; never a tool chooser (1).
3. **A model-state uncertainty score, in shadow.** Goal: knows. Two-answer agreement or logprobs, logged as a number beside the current embedding score. Test: on item 1's stratum, which score better predicts "ChatGPT searched and our no-search answer was judged wrong". Cost: one short extra generation in the background. Risk: latency if ever inline; calibration. Rules: 1 (architect verdict on whether it fits the exception).
4. **Parallel sub-question research as a background job.** Goal: research. Planner splits, searches run side by side, existing notes and checks apply, a merge step lists where sources disagree. Test: web stratum plus about 20 multi-source questions; judge coverage, supported claims, distinct sites, time. Cost: medium to large build; shares the chat GPU. Risk: reverses "no subagents" in `PROJECT-DEEP-01`. Rules: 7 (page budget and host pace), V1.
5. **GEPA offline with Max as reflector.** Goals: all three. Evolve the note, claim, judge and research prompts on fair turns outside the 240; accept on the frozen set. Cost: overnight Max lease. Risk: overfitting; evolved text may smuggle in length or fixed-wording rules. Rules: 3, 5, 6, 13.
6. **Prefetch the offline library.** Goal: fast. Query Kiwix with the message while the model starts, for every turn alike, so a reference call returns at once. Test: time to first grounded word on the web stratum. Cost: small. Risk: wasted lookups. Rules: 1 (it must not change what the model is offered or told; architect verdict). Never prefetch the web: it would send queries nobody asked for.
7. **Batch and defer background work.** Goal: fast. One prompt for a turn's judge questions; consolidation at idle. Test: chat first-token time under judge load; judge agreement before and after. Cost: small. Risk: answers shift with question order.
8. **Vet candidates on the new strata.** Goals: fast, research. Inkling 2 Mini and Tongyi DeepResearch as research workers; Kapitsa as an engine, with a fidelity check. Test: items 1 and 4 on a side process. Cost: about 20 GB each. Risk: Inkling's confident errors. Rules: 8, 11, 13; minors record.
9. **Train the judge on Max-labeled data.** Goal: knows. LoRA on the 4B from labels Max writes offline. Test: `judge-eval.ts` held-out split. Cost: GPU hours, a new Stack pipeline. Risk: weights trained on household data must never leave the home.
10. **Do not build:** self-refine on chat replies, voting, a wording-based tool router, hosted Jev.

## Not verified

Whether Splash returns logprobs. Kapitsa's speed. Every Jev-family number. Grounding-model license terms. Whether "jev" meant Jev.

## Sources

- https://arxiv.org/abs/2507.19457
- https://gepa-ai.github.io/gepa/guides/use-cases/
- https://arxiv.org/pdf/2505.23060
- https://arxiv.org/pdf/2404.17140
- https://arxiv.org/html/2604.22273v2
- https://arxiv.org/abs/2606.08471
- https://arxiv.org/pdf/2510.14913
- https://arxiv.org/pdf/2611.11201
- https://www.thoughtworks.com/en-us/radar/techniques/ralph-loop
- https://thinkingmachines.ai/model-card/inkling-2-mini/
- https://openrouter.ai/docs/agent-sdk/call-model/doom-loop-detection
- https://arxiv.org/pdf/2510.04618
- https://pypi.org/project/mlx-lm-lora/
- https://github.com/hmbown/mlxsmith
- https://arxiv.org/pdf/2604.17073
- https://arxiv.org/pdf/2506.09038
- https://arxiv.org/abs/2501.12835
- https://arxiv.org/pdf/2604.26649
- https://arxiv.org/abs/2406.15927
- https://arxiv.org/abs/2610.34714
- https://github.com/LearningCircuit/local-deep-research
- https://arxiv.org/abs/2603.28376
- https://huggingface.co/bartowski/Alibaba-NLP_Tongyi-DeepResearch-30B-A3B-GGUF
- https://arxiv.org/pdf/2404.10774
- https://arxiv.org/pdf/2604.01652
- https://korben.info/en/kapitsa-fast-local-llm-engine-apple-silicon.html
- https://github.com/nace-ai/kapitsa/wiki
- https://neurips.cc/virtual/2026/poster/139658
- https://arxiv.org/pdf/2610.31479
- https://arxiv.org/abs/2603.18897
- https://blog.google/innovation-and-ai/technology/developers-tools/diffusion-gemma-faster-text-generation/
- https://www.theregister.com/ai-and-ml/2026/09/29/open-source-tool-distills-jev-so-you-can-run-it-locally/5299856
- https://github.com/lawrence3699/jev-style
- https://jevagentharness.github.io/
- https://arxiv.org/abs/2609.26550
- https://arxiv.org/abs/2611.15592
- https://arxiv.org/abs/2512.19171
