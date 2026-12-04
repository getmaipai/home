# Independent review: 2026-12-02

## 1. Verdict in five lines

The repair-first direction is right; the proposed program is too large and its causal conclusions are premature.
The biggest risk is optimizing against a biased ruler, then mistaking configuration or grading artifacts for intelligence gains.
The biggest missed opportunity is a small diagnostic matrix that separates missing evidence, lost context, model capability and harness failure.
Prioritize effective-request proof, complete answers, evidence retention and reliable coding execution before routers or new models.
Keep dynamic boosting experimental until it improves completed answers per household minute on untouched tasks.

Scope: pack-only local reading plus selected public primary sources. No engines, builds or tests run. “Measured” below means reported measurements in the pack, not independent replication. DS means `01-decision-sheet.md`; report citations are relative to `reports/`.

## 2. What is wrong or doubtful

**The diagnosis outruns the evidence.** DS section 1 says chat is mostly a search/presentation problem and coding mostly a serving problem. Neither gap has been measured on matched tasks. Cross-vendor benchmark scores cannot assign causality. Coding logs condition on task selection, retries and infrastructure availability; longer contexts and more searches could be consequences of harder tasks. Fix known defects, but keep raw capability as a live hypothesis. (`coding-gap-research-2026-12-02.md`, sections 1 and 2.)

**Several tests measure the wrong target.** ChatGPT searching is an action label, not proof search was necessary. Excluding searched turns and long histories makes the core chat sample unsuitable for diagnosing research or context failures. Teacher-forced ChatGPT history measures one-step continuation, not Home's ability to sustain a conversation. The 91-versus-241-word comparison mixes eras, models and questions; it does not establish a preferred length. (`chatgpt-gap-harness-design-2026-12-02.md`, sections 1, 2 and 4.)

**The engine benchmark supports a narrow upgrade, not broad equivalence.** Its 128-token outputs are mostly reasoning; its warm TTFT and decode figures do not explain the 399 ms/149 tok/s application baseline. Five repeats give little tail evidence, and one concurrent p90 worsens. Zero refusals in ten prompts leaves a roughly 26% one-sided 95% upper bound under an independent binomial model. The discarded empty answers with thinking enabled expose a product failure, even if they are not refusals. (`evidence/splash-1-7-5-bench.md`, Setup, Speed, Adult prompts.)

**Native output is not an authorization boundary.** The measured engine returns an undeclared `delete_file` call and accepts unsupported strict schemas, contradicting `tool-routers-and-small-encoders-2026-12-02.md`, section A. DS D45 should not be “leave” until application-side allowlists and argument validation are demonstrated. This is not evidence that unauthorized execution occurred.

**The consolidation still contains incompatible instructions.** W3 to W6 use Pi while section 2 forbids relying on Pi until W1 to W6 finish. G5/A5 escalate to a Max planner with a 27B worker while the coding section explicitly rejects that arrangement. S2 proposes DRY although the measured Splash lacks it. The corrected thinking field must also reach `defaultThinkingOff` and the budget validator: the supplied `repo/stack/codingWire.ts` recognizes the old name. Renaming only the outbound field is insufficient.

**A more capable scorer may already be available.** `decision-models-and-looping-2026-12-02.md`, Question A, reports Splash `/v1/systemone` and `/v1/judgments`; DS largely loses this lead while treating absent chat logprobs as decisive. Verify the endpoint before adding a model. A choice probability is still not calibrated truth confidence.

## 3. What is missing

**Add diagnostic interventions before adding architectures.** On the same failed question, compare ordinary input, independently selected correct evidence, and a minimal sufficient history. Then compare raw engine and Home. These interventions expose whether retrieval, context construction or the generator limits quality. An oracle-evidence win is an upper-bound diagnostic, not a deployable result.

Add three measurements:

- **Evidence survival:** required facts found, retained in notes, delivered to the writer, correctly asserted and correctly cited. Quote presence and source-name presence do not prove entailment. Deduplicate syndicated sources. The “no new URL” stop can terminate useful research into another passage of an existing source. (`repo/home/research-tiers-2026-11-01.md`, stop rule.)
- **Selective prediction:** error among accepted answers versus coverage, plus gains and harms caused specifically by escalation. Agreement predicts confidence imperfectly; uncertainty does not establish that thinking will help. Include genuinely unanswerable questions and correct abstentions.
- **Product completion:** time to first useful answer, time to final stable answer, cancellation, empty/truncated replies, and p95 under another household turn. Separate warm/cold and reasoning/answer tokens. Judge presentation in Home's renderer now, not only after prompt optimization.

For memory, add lexical-plus-vector retrieval and measure candidate recall before reranking. A reranker cannot recover a fact absent from its candidates. Test contradiction, temporal updates and person isolation separately from relevance.

## 4. My top ten actions

Gains are expectations, not measured forecasts. Costs are implementation estimates. Each one-hour test is a screen, not adoption evidence; preparation time is additional. “Up” or “down” indicates disagreement with DS priority.

| Rank and action | Expected gain; cost; risk | One-hour kill test |
|---|---|---|
| 1. Fix and prove effective requests | Makes every result interpretable; half day; changed defaults | Exercise chat and coding streaming/nonstreaming routes with two distinct budgets and samplers. Require resolved receipts, answer headroom and off-mode proof. Stop on any dropped control. |
| 2. Adopt a minimal evaluation runner, not the full miner | Prevents days of misleading work; half day; adapter drift | Replay 12 chat cases and 3 prepared coding tasks, including an intentional failure. Require reproducible grading, artifacts and resume behavior. |
| 3. Test output headroom and truncation, up | Completes otherwise missing answers; hours; runaway generation | Matched long-code and reasoning cases with enough room after thinking. Reject if completeness does not improve or looping dominates. Do not first require custom DRY development. |
| 4. Repair coding reliability and window accounting, up | Removes unusable runs and context loss; half day; queue delay | Probe the actual context boundary and replay 4 prepared longer tasks. Require honest queue/fallback records and retained requirements across compaction. |
| 5. Test evidence survival, up | Potentially large research gain without more searches; half day; oracle bias | Six recorded failures with manually checked evidence. Compare page-to-note-to-answer losses; stop adding search depth if correct evidence is already being discarded. |
| 6. Establish matched coding baselines and one harness crossover | Locates the actionable gap; day; small sample | Four identical tasks, local versus Luna, plus a local alternative-harness subset. Reject the experiment if permissions, tests or inputs differ. Larger run follows. |
| 7. Test coder sampling, then stock weights | Plausible quality and speed gains; hours plus download; refusals or changed quant | Prepared short replay, one variable at a time, fixed time budget. Stop on repeatable regressions or no speed advantage. No causal claim from a combined swap. |
| 8. Audit cache and contention before changing engines | Lower repeated-turn latency; hours; stale context | Interleave ten-turn replays and a background helper. Require improved useful-answer latency and retained recent facts, not an arbitrary 90% cache ratio. |
| 9. Test claim judge and retrieval stages, up | Better grounding and recall; half day; correlated mistakes | Small labeled sets with contradicted but highly relevant passages. Compare existing scorer interfaces, candidate recall and reranking separately. Reject relevance-as-truth behavior. |
| 10. Sweep thinking, then shadow boosting, down | Narrow reasoning gain; hours; latency and false confidence | Off/medium/high with intact answer allowance; compare disagreements against gains from thinking. Park the gate if it cannot beat fixed effort at equal wall time. |

Presentation prompts remain cheap side experiments. New engines, a router migration, GEPA and training wait for a diagnosed bottleneck.

## 5. Dynamic boosting

**The strongest practical foundation here is externally verified retry with bounded effort.** Use execution or task-specific checks where available; use evidence-based support checks for research, with their own measured error. No universal proven gate for household prose is established by this pack.

DART is a reasonable research candidate, not validation of B1. Its paper uses the grading tests for the main coding gate, making accepted code correct by construction; partial-test analysis is weaker. It also explicitly separates thinking and answering to avoid truncation artifacts. Those details matter more here than its headline gain. [Authors' measured results, not local replication: DART, sections 3.2, 5.3 and limitations](https://arxiv.org/html/2606.23181v4).

Keep Instant unchanged. For an opt-in Auto experiment, show progress promptly but hold substantive claims until the chosen path finishes. Streaming draft one defeats the acceptance gate: people can act on the error before the correction. A “Checked” badge overstates agreement. Changing rule 10 is an owner decision, not an excuse to design around first-token optics.

First test fixed effort with sufficient answer space. Then test two drafts offline on checkable tasks, with hidden grading tests distinct from routing tests. Compare against one fresh retry and fixed thinking at equal total time. Count both drafts, verifier time, prefill and household contention, not just thinking tokens saved. Do not reuse a read-only shadow design for side-effectful tools.

Separate missing evidence from reasoning failure. Fetching evidence may help the former; another internal deliberation may not. Choose a boost rate from measured benefit and cost, not the contradictory 30%/35% quotas. The 80 ms budget does not logically rule out every pre-answer trigger; its actual latency must be measured.

## 6. Adopt versus build

**Adopt evaluation plumbing; retain the product's policy boundary.** Inspect supplies datasets, scorers, logs and external-agent bridges, so test it before building another runner and review UI. Home-specific replay, receipts, task isolation and statistical decisions remain custom. [Vendor documentation: Inspect](https://inspect.aisi.org.uk/), [Agent Bridge](https://inspect.aisi.org.uk/agent-bridge.html).

Keep Splash, the governor/lease, identity and age gates, egress control and Home's turn engine. Use native Splash controls through a small tested adapter. Reject “delete translation and clamping” as a blanket recommendation: engine naming belongs in the adapter, but per-person restrictions and aggregate resource enforcement remain necessary. (`existing-projects-adopt-or-build-2026-12-02.md`, section 5A.)

Demote llama-server router migration. Its publisher describes a **multi-process** architecture, contradicting the report's single-process claim. The existing llama-server already supplies logprobs; routing does not newly enable them. Another eviction policy must cooperate with the governor. [Vendor architecture documentation](https://huggingface.co/blog/ggml-org/model-management-in-llamacpp).

Keep Pi as the control and test mini-SWE-agent or another harness as an arm. Keep research orchestration until a matched comparison shows a better alternative. Use standalone GEPA later on verifiable labels, with separate optimization and final test sets. Kapitsa and oMLX stay benchmark candidates. Do not adopt a large framework merely for stars or an unrelated benchmark win.

## 7. Rapid protocol

**Useful for triage, not statistically sound as currently claimed.** Correct these before automating verdicts:

1. **Failure-selected coding tasks bias the comparison.** Baseline failures plus 15 passes overrepresent opportunities to improve, and stochastic failures regress toward the mean. Rerun baseline and candidate on the same selected subset; report it as diagnostic. Confirm on a representative fresh set. Six fixes and one regression gives an exact one-sided sign-test probability of 8/128 = 0.0625, not below 0.05. (`coding-gap-harness-design-2026-12-02.md`, section 4.)
2. **Power requires discordance assumptions.** McNemar power depends on both gains and losses, not net improvement alone. Alpha 0.10 does not generally imply 5% false keeps. Supply simulation assumptions and code before adopting DS section 3c's percentages.
3. **The sequential preference score is not automatically a Wald test.** Specify null/alternative win, loss and tie probabilities and derive or calibrate boundaries. Judge disagreement converted to ties can hide systematic errors. Human calibration must contain clear wins, losses and ties, not only baseline-versus-baseline pairs. More samples do not repair systematic judge bias.
4. **Do not stop a sweep because endpoints tie.** A middle thinking budget can win while both extremes fail. Test a plausible middle. Lack of significance means PARK, not equivalence or KILL.
5. **B1 cannot certify a two-point margin with this sample.** Even zero harmful switches in 120 independent questions leaves roughly a 2.5% one-sided 95% upper bound. The 40 unlabeled turns cannot establish correctness.
6. **Keep fresh confirmation genuinely fresh.** Split by conversation, related change and task family; never repeatedly inspect the final holdout. Twelve research questions repeated three times are twelve question clusters, not 36 independent topics. “Twice the noise floor” is not a confidence interval. Report paired question-level uncertainty and reserve a final combined-configuration test.

Predeclare one main metric, minimum worthwhile effect, resource budget and stopping rule. Report gains, losses, uncertainty and unresolved cases. Retain an all-attempts product metric alongside infrastructure-conditioned model accuracy. The claimed 0.2 false GOs assumes independent fresh stages and controlled selection; it is not a general guarantee.

## 8. Coding gap

**My diagnosis is an unresolved mixture of capability, task framing, context handling and execution reliability.** Known serving defects justify repair, not the claim that fixing them closes the frontier gap.

Order: prove controls; validate environments and hidden tests; align real context; compare matched tasks; cross over the local model into another harness; then test sampling, stock weights, navigation support and fresh retries. Separate model swaps from quantization and residency changes. The reported stock speed advantage is confounded by server/configuration differences.

Red-at-parent/green-at-commit proves discrimination, not specification completeness. Keep hidden tests outside the agent-readable tree and test selection loop. Derive issue-style briefs without exposing reference fixes; an identifier leak check cannot catch conceptual leakage. Include UI behavior and tasks beyond six files if whole features are the complaint.

Inspect the wrapper's own burden: `repo/home/pi-lane.md` runs type checks after every edit; `repo/home/local-coder-method.md` repeats instructions across three locations and demands stepwise checks. Count time spent checking, duplicated instructions and information lost by output compression before blaming navigation. Bash-per-edit ratios alone do not identify the cause.

Measure accepted complete changes per hour, reviewer minutes, hidden failures and Max occupancy. Pass@2 is an oracle statistic unless a selector can choose the passing attempt without seeing hidden tests.

## 9. Owner decisions and risks

**Decide the service contract before tuning it.** Specify acceptable time to a trustworthy answer, permitted household degradation during Max, and whether a delayed final answer is preferable to a fast answer followed by corrections.

Confirm stock weights for coding-only use and the boundary for owner-export evaluation. Existing cloud possession of prompts does not mean newly generated local answers or injected memory are already held there. Keep that evaluation inside the explicitly allowed corpus.

Persistent cache needs deletion and temporary-session behavior, not merely locality. Frozen memory improves caching but must invalidate on deletion, corrected facts or access changes. Learning from household text creates a separate retention problem; defer adapters until consent, isolation and rebuilding after deletion are resolved.

## 10. Needs checking

- Raw coding receipts, per-example scores, simulation code and the cited held-out research report: not in the pack; reported rates remain unverified.
- Splash decision endpoints, enforced schemas, effective thinking on every route, actual context overflow behavior, two-stream cost and cancellation: not independently verified.
- Search-head sample size, temporal split, drift and independently labeled search benefit: not in the pack.
- Full-page-to-answer evidence retention, application tool authorization and cache deletion guarantees: insufficient implementation evidence in the pack.
- Current model licenses, candidate engine fidelity, the second LiteLLM incident and the reported ChatGPT Auto rollback: not independently verified; none should determine this program's first wave.
- Actual cold/warm end-to-end latency, Max household impact and whether the one-hour estimates include preparation: not established.
