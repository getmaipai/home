# Unconstrained critique of the local model program (2026-12-02)

Read-only. Inputs: `docs/design/RULES.md` (chat turn and engine boundary; the other sections do not bear on these goals), the program index and its five reports, `search-assist-history-2026-12-01.md`, the sibling scratchpad reports `opus-qwen4.md` and `opus-looping-independent.md`, and fresh extended web searches. Tags: (measured here) repo docs, (paper) authors' own numbers, (secondary) blogs, (unverified). Paper numbers were read from abstracts and search summaries, not rerun. The detailed survey `opus-context-thinking-decoding.md` did not exist when this was written; section 3 gives judgments only.

## Bottom line

1. With rule 1 set aside, three "do not build" verdicts fall: the think-harder gate, a search trigger before generation, and parallel research workers. Four hold: a model-picking router, voting, blind self-refine, a tool shortlist at 16 tools.
2. The gap to ChatGPT is mostly search recall, presentation and research depth, not model strength. Rules 1, 4, 5, 13 and 6a as written block or slow all three.
3. The cloud or Codex judge in the program index breaks the one fixed goal. Drop it; Max is not a contestant in v1, so Max judges.
4. Our 149 tok/s is about half of what outside sources report for the same engine, model and chip. Explain that before any new engine.
5. Of the inference-time topics, context discipline and thinking control matter most. Decoding is already near the frontier; its open problems are configuration errors, not missing methods.

## 1. Verdicts with the rules set aside

| Earlier verdict | Holds? | Why |
|---|---|---|
| No chat router | Holds | Standard is resident at 399 ms; Max is a 93 GB swap. Only a background second opinion on flagged answers makes sense. |
| No cascade | Half wrong | The review's own source (arXiv 2605.06350) finds two-model cascades beat single-model selection by 2.1 to 8.2 points; only depth past two fails. The cascade that fits is same-model: 35B without thinking, then with. |
| No think-harder gate | Does not hold | Thinking is 0 by default, 512 when toggled. EDRM (2605.22873) picks direct or reasoning from early entropy, no training, 3B to 35B models, 16 to 55% fewer tokens at comparable accuracy (paper). The review argued from speed; the goal is quality. |
| No tool shortlist | Holds at 16 | AppSelectBench gives mid-size open models 3 to 5% from retrieval (paper). Unmeasured here; run TOOLREPAIR-BENCH-01. |
| No self-refine | Holds, narrower | Evidence cited was 1.5B models. At our size RefineBench shows Qwen3-30B-A3B at minus 1.6% (Instruct) and plus 1.4% (Thinking). Refinement with outside feedback works. |
| No voting | Holds inline | For research, verify candidates: asymmetric verification gave large gains for little verifier compute, Tongyi-DeepResearch-30B included (2510.06135, paper). |
| Jev-style never a chooser | Wrong as stated | The tools report quoted half the result. Without a fitted threshold, minus 19 points; with one, and the LLM deciding below it, 81 to 89% cheaper, 2.5 times faster, under 3 points lost (paper). Small gain at 16 tools; useful inside the research agent. |
| Vet Inkling 2 Mini (rank 4) | Demote to watch | Card admits confident errors and loops; one hands-on agent test looped for an hour (secondary); it ties Qwen3.8-27B on the Artificial Analysis index. |
| GEPA "fit: good" | Overstated | Local study (2610.26020): Qwen3.8-27B MATH-500 0.828 to 0.904, nothing on HotpotQA, and a sibling optimizer's gain reversed on held-out data. Use only where the metric is crisp. |
| Wait for Qwen4 | No | No open weights (confirmed by `opus-qwen4.md` and a fresh search). |

## 2. Rules that look wrong, outdated or too strict

**Rule 1 (the model decides). Wrong in its premise; it blocks a clearly better design.**
- It bans a wording classifier, then ships two. The search head scores 100% precision and 93.8% recall held-out (measured here), yet may act only after the model has written a full answer with no search: one wasted generation per rescued turn.
- "The model knows when to search" is contradicted. "Search, Do not Guess" (2604.04651): skipping search on the most confident queries costs a 32B 0.6 points at 10% skipped and 5.2 at 20%; small models lose 15 to 22. Our chat model has no tool-decision record at all (MODEL-VET-02). ChatGPT searched in 40.4% of Jesse's conversations.
- The reports stretched it: the text names "a search or a tool", not thinking depth.
- Its clause "memory reaches the model as injected context, never as a tool" blocks model-led recall. A tool loop over hybrid retrieval reports 95.6% on LongMemEval (vendor); plain embedding retrieval falls from 37.1 to 7.4 F1 as evidence spreads out (paper).
- Right: no regex or word lists; no signal removes a model's call; safety gates outrank everything.
- **Better:** "No hand-written word rule decides a search or tool. Any measured signal may add a search, before or after generation, under a recorded false-search bar. No signal removes a call. Offline sources are retrieved every turn. Memory is injected and also searchable by the model. Thinking and research depth may be set the same way."
- Privacy: more web searches send more queries out. Retrieve offline (Kiwix, memory) every turn; gate only the web.

**Rule 4 (launch at the largest window; size history to it). Wrong on quality.** Advertised and effective context differ: RULER puts a 128K model near 64K effective; NoLiMa has 11 of 13 models under half their short-context score at 32K; four open flagships degrade between 32K and 48K (2606.29718, paper). Filling 131,072 tokens buys worse answers and slower prefill. **Better:** "History is sized to the model's measured effective length, a field in its record; compaction starts there. The engine may launch larger for headroom." The 32K Max pin already breaks the rule's letter and is probably closer to right.

**Rules 5 and 13 ("not shorter, plainer" than the bare model). Outdated.** The 2026 reference answers have a median of 91 words and 20% headers; the 4o era had 241 and 71% (measured here). The rule protects the verbosity the goal asks us to remove. **Better:** "Replies win or tie blind preference against the bare model and the reference set; length is an outcome." Count `length` finishes at the 1,536-token ceiling: 40% of fair turns are coding.

**Rule 6a (no person text in logs). Too strict for self-improvement.** Keep it for logs and admin pages; add a consented, per-person learning store that only offline local jobs read.

**Rule 2 (engine native). Right, with a gap.** Splash refuses `logprobs`, so the rule plus the pin block model-state uncertainty. A missing signal should be a Stack engine requirement; Splash is our component.

**Rule 3.** Fine as a rule; the records are wrong (section 3). **Rule 10** forbids fixing streamed text, so research answers should be held and released checked. **Rules 0, 6, 7, 8, 9, 11, 12, 14, E1 to E8:** no conflict. `PROJECT-DEEP-01` ("no subagents") is a design note; WebSwarm's delegation beat ReAct by 17.5 points on BrowseComp-Plus (2607.08662, paper).

## 3. Context, thinking, decoding: what matters and what is set wrong

**Context (highest value).**
- Effective window, not maximum (rule 4 above). Measure the 35B at 8K, 32K, 64K and 128K on whole-conversation questions; one source saw those fall from 67% to 27% while single facts held (secondary).
- Prefix cache. Home's prompt is not append-only, so cache hits are lost every turn; this outweighs any decode gain. Fix the prompt order (stable prefix, tools, then volatile blocks last).
- Persistent cache is kept off "for privacy". A cache on the hub's own disk leaves nothing; the conversations already sit in SQLite there. Turn it on for the stable prefix at least.
- Memory recall is cosine floors on a 2021-class embedder with no rerank. Fill the reranker and add a recall tool.
- KV quantization, eviction and SSD offload: low value. Standard chat uses 22 of 128 GB. They matter only for Max.

**Thinking.**
- 0 or 512 is arbitrary. Accuracy peaks then falls with budget (82 to 87, then 70% at 16K tokens, paper); most models spend over 1,300 tokens on trivial queries (ICLR 2026); our own coding bench lost 3 of 10 uncapped (measured here). The optimum tracks difficulty, so the answer is a gate with three levels (off, about 1,000, about 4,000), not a toggle.
- Quantized models over-think (2606.00206): a penalty on hesitation markers cut reasoning 12 to 23% at equal accuracy across three quantization methods. Paraphrase loops beat every sampler; only a budget or similarity stop catches them (`opus-looping-independent.md`).
- Thinking does not fix missing knowledge (AbstentionBench: abstention down 24%). Search does.

**Decoding.**
- Two sampling records for the chat model disagree: Home sends DRY 0.8, XTC 0.5, min_p 0.05; the Stack holds presence 1.5; Splash accepts neither DRY nor XTC (code, per the Opus report). Nobody knows what the live model samples with. Fix first.
- Presence 1.5 is the card's general preset; the card's coding preset is 0. Chat is 40% code and gets 1.5. At least one runtime skips speculation whenever a presence penalty is set (secondary); that is a candidate cause of 149 against 281 tok/s. Unverified; test presence 0 with DRY.
- Speculation: keep the DFlash draft; test the model's own MTP heads (`--spec-type mtp` exists for this model) and tree drafting (Kapitsa claims 346 tok/s, vendor) with a fidelity check.
- Constrained decoding: reason first, constrain the final value. Diffusion text models: watch only.

## 4. Unconstrained design for this machine

- **Models.** Fast chat: Qwen3.6-35B-A3B on Splash, three thinking levels, Q6 file tried. Controller: a 4B on llama-server (it returns logprobs) for one-token calibrated decisions. Reranker 0.6B. Research workers: the 35B, several at once. Planner and verifier candidate the earlier reports missed: gpt-oss-120b (Apache-2.0; 42.89% on BrowseComp-Plus against 10.36% for Qwen3-32B, paper); censored, so never chat. Reject DeepSeek V4 Flash (84% hallucination rate on AA-Omniscience, secondary). Teacher and judge: Max, offline.
- **Uncertainty, three layers.** Before generation: offline retrieval always, search head plus a one-token controller question, speculative web search above the bar. During: entropy or self-assessed thinking gate. After: grounding check with a probability; append a sourced correction or offer a research job. Thresholds fit on the 2,912 turns where ChatGPT searched.
- **Research agent.** Background job with a result card: planner, parallel workers in separate contexts, quote-checked notes, claim verifier, a fixed disagreement table, synthesis from notes only.
- **Self-improvement, nightly, local.** Refit thresholds; GEPA on crisp metrics; controller LoRA on Max labels; then a chat-model LoRA for search consistency and presentation, distilled from the 3,188 recent reference answers. Promote on paired wins only. OpenAI's terms on training from outputs are Jesse's call.
- **Evaluation.** Gap harness with local judges (Max plus one other family), 80 blind votes, strata for search, abstention, synthesis and long conversations; headline weighted by real use.

## 5. Roadmap

| # | Item | Bucket | Gain | Cost | Test |
|---|---|---|---|---|---|
| 1 | Gap harness, all local, new strata | Fits | The ruler | 4 days | Judge agreement with Jesse's votes |
| 2 | Decoding audit: one sampling record, presence 0 plus DRY, 149 against 281, Splash 1.7.5, MTP arm | Fits | Up to 2 times decode (unverified) | Days | CHAT-AB-01 speed and repetition rows, fidelity |
| 3 | Append-only prompt, persistent prefix cache | Fits | First token on every turn | Days | `cache_n`, first-token time |
| 4 | Judge as one-token calibrated decisions; fill rerank | Fits | Memory capture (4 from 337 turns) | Small | F1, Brier |
| 5 | Thinking levels and gate | Fits (Jesse confirms rule 1's scope) | Content wins on hard prompts | Small | Harness, off, fixed and gated arms |
| 6 | Parallel research job | Fits; reverses PROJECT-DEEP-01 | Largest for multi-source answers | 1 to 2 weeks | Supported claims, coverage, sites |
| 7 | Search before generation; memory recall tool | Rule 1 change | One generation saved per rescue; recall | Small | Search stratum; LongMemEval |
| 8 | Effective-window sizing | Rule 4 change | Long-chat quality, prefill time | Small | Long-conversation stratum at four sizes |
| 9 | Presentation by preference; learning store and nightly loop | Rules 5, 13, 6a change | Most visible gap closer; compounding | Small, then medium | Presentation pass; paired wins |
| 10 | Chat-model LoRA; model-state signals; gpt-oss-120b, Tongyi, Kapitsa | Research first | Possibly largest | GPU days | Frozen set, draft acceptance |

## 6. Contradictions

- **Privacy:** the index's cloud judge against "nothing leaves the home". Local answers would leave; regex redaction leaks.
- **Persistent cache:** kept off for privacy, though it never leaves the hub.
- **Cascades:** review item 10 against its own source.
- **Rule 1 scope:** the index says it rejects a thinking gate; the text does not.
- **Speed:** the review says 149 tok/s "beats both"; the loops report quotes Splash at 281 unremarked.
- **Sampling:** the review reports the card's set as live; Home sends another.
- **Thinking as remedy:** the loops report says reasoning hurts abstention; the harness maps `wrong_fact` to thinking on.
- **Router:** the harness lists one as a remedy; the review bans it.
- **Formatter pass:** proposed by the harness; barred by rule 10 and by the loops report.
- **Judge premise:** "33% precision" rests on 30 cases; MiniCheck is offered as a fix and shown level with the 4B elsewhere.
- **Rule 4:** the review wants a larger Max window to satisfy it; the evidence favors smaller effective windows.

## Not verified

Every outside number above; the presence-penalty cause of the speed gap; Kapitsa; whether ChatGPT still auto-escalates thinking; the live 35B's search recall and effective window, which nobody has measured.

Sources: https://arxiv.org/abs/2604.04651 , https://arxiv.org/abs/2605.22873 , https://arxiv.org/abs/2605.06350 , https://arxiv.org/abs/2610.26020 , https://arxiv.org/abs/2607.08662 , https://arxiv.org/abs/2510.06135 , https://arxiv.org/abs/2508.06600 , https://arxiv.org/abs/2511.19957 , https://arxiv.org/abs/2606.29718 , https://arxiv.org/abs/2606.00206 , https://arxiv.org/abs/2506.04210 , https://arxiv.org/abs/2606.24775 , https://proceedings.iclr.cc/paper_files/paper/2026/file/835b6c04ca2daaa1a682c2eaad4a70ea-Paper-Conference.pdf , https://proceedings.iclr.cc/paper_files/paper/2026/file/0f63515b14f33c008158213c7b6191c6-Paper-Conference.pdf , https://jevagentharness.github.io/ , https://github.com/nace-ai/kapitsa , https://huggingface.co/Qwen/Qwen3.6-35B-A3B , https://github.com/krcm0209/sous/issues/165 , https://johnpaulwile.substack.com/p/multi-token-prediction-mtp-in-llamacpp , https://ringarc.ai/labs/tech/context-rot-lost-middle , https://openrouter.ai/blog/tutorials/context-rot/ , https://mem0.ai/blog/state-of-ai-agent-memory-2026 , https://kingy.ai/blog/qwen3-8-27b-vs-deepseek-v4-flash/ , https://goremy.ai/blog/articles/inkling-2-mini-review-benchmarks-vs-qwen-hands-on , https://llmcheck.net/blog/qwen-4-1-vs-qwen-4/
