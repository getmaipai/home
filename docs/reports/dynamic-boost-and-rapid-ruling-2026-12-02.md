# Dynamic boost and rapid ruling: review (2026-12-02)

Read-only; no engine run. Tags: [W] checked on the web now, [R] from our reports, [K] prior knowledge, [C] computed here, [E] my estimate.

## Bottom line

1. **Dynamic boost is feasible on the resident 35B, and one published method fits our model family.** DART (EMNLP 2026 Findings) gates thinking on Qwen3 8B to 32B by whether two no-think drafts agree. Adopt it with four named deviations; never switch models inside a chat turn.
2. **The leader backed away from silent escalation.** ChatGPT's auto-switch to Thinking was reported off for Plus and Pro from September 2026, replaced by a slider [W, secondary]. Keep the person's control on top.
3. **Expected gain is real but narrow:** the always-think gain on hard reasoning and code turns at a third to a half of its time; near zero on everyday chat. Search, not thinking, fixes knowledge gaps.
4. **Section 3c kills real effects.** Its 5-of-20 rule drops a true +20-point improvement 55% of the time and a +30-point one 31% of the time [C].

## 1. How the leaders do it

| Approach | Who | Evidence | Replicable here? |
|---|---|---|---|
| Model decides its own thinking | Claude adaptive thinking plus `effort`; Gemini dynamic thinking [W] | Vendor default, trained in | No. Qwen3.x has a hard switch, not a trained self-switch |
| Trained request router, fast vs thinking variant | ChatGPT Auto, 2025 [W] | Launch backlash; reported off for paid tiers. LLMRouterBench: routers, commercial included, fail to beat the best single model. DART's trained routers scored below always-think [W] | No, and not worth it |
| Thinking budget with a trained stop line | Qwen3 report and quickstart [W] | Gains rise with budget; knees near 2k to 3k tokens [R] | Yes, once D22 is fixed |
| Draft-agreement gate (DART) | Lee et al., Qwen3 8B, 14B, 32B [W] | Matches or beats always-think in 13 of 14 pairs; 32 to 73% fewer thinking tokens; 2.3 times faster; 52 to 85% of queries skip thinking. Limits: math and code only; multiple choice excluded (agreement barely tracks thinking's benefit); open chat untested; 61% of remaining errors are drafts agreeing on a wrong answer | Yes, where answers can be checked for equivalence |
| Ask the model whether to think | HRBench family; DART baseline [W] | 85.8 on MATH-500, about 10% on HumanEval | Shadow only |
| Early exit while thinking | s1 [K]; DEER, ICLR 2026: 19 to 80% shorter reasoning, accuracy held [W]; risk-controlled exit failed 18 of 44 task transfers [W] | Good, needs token confidence | No: Splash 1.7.0 has no logprobs |
| Uncertainty-triggered retrieval | Self-RAG, FLARE, Adaptive-RAG [K]; ACL 2025, 35 methods: plain uncertainty matches complex pipelines [W] | Measured | Built: tool call plus search-assist rescue |
| Two-model cascade | FrugalGPT, AutoMix [K]; Google speculative cascades [W] | Research stage; 2.1 to 8.2 points [R] | Coding only (Max is a 93 GB swap) |
| Verifier-triggered retry | Coding agents: retry, decompose, escalate [W, practice] | Works when the check is outside the model [R] | Yes; pi-lane has it |
| Fast answer, then amend | HRBench "speculative execution": more accuracy, more tokens [W, abstract] | No leading product confirmed amending a streamed answer; leaders show thinking first [K] | Would be our invention |

## 2. Design for Home: an Auto answer style

Auto picks a rung of the existing tiers. No new lever, no new model.

**Adopted as documented**
- **Manual control wins.** A person who picks Instant is never boosted. Details shows "Answered with: Thinking (auto)".
- **Budgeted thinking** by Qwen's own mechanism: two budgets set by the T1 sweep, about 2,000 and 6,000 tokens (13 s and 40 s at 149 tok/s [C]).
- **DART stage 1 as trigger:** two no-think drafts; agreement keeps the Instant answer, disagreement escalates.
- **Adaptive retrieval:** the model's search call plus the rescue.
- **Retry on a failed outside check only:** empty search, failed quote or claim check, failed code test.
- **Deep work as a background job with a result card,** as leaders ship it.

**Deviations from DART, with reasons**
1. *One draft is streamed.* DART withholds both drafts (accepted queries averaged 14.6 s on its testbed). Section 3a leaves about 80 ms of first-token room, so draft 1 streams as the Instant answer and draft 2 runs hidden in the same Splash batch.
2. *Fixed budget, not entropy-mapped.* Stage 2 needs token entropy; Splash refuses logprobs (F3).
3. *Equivalence for prose.* DART tested string match (math) and tests (code). For prose the documented option is two-way entailment between drafts (semantic entropy [K]) by the small judge; unproven on our judge, so shadow first. Until then Auto boosts only turns whose drafts reduce to a short checkable answer or to code.
4. *Escalate one tier, not think-only.* The turn reruns at the Thinking tier (thinking plus up to 4 rounds, search still the model's call), because thinking cuts abstention 24% [R] and agreement says little on knowledge items.

**Our one invention, marked**
- *Appended second look.* After the streamed answer: a "Checking a bit more" row (Jesse's approved Instant self-check wording) within 3 s, then an "After a closer look" block only if the checked answer differs; otherwise a quiet "Checked" mark. Reason: rule 10 forbids retracting streamed text and the budget forbids withholding. Test against the documented alternative (withhold both drafts; first paint about 2 s later [E]).

**Speed budget.** Easy turn: first token unchanged, total at most plus 25% (two-stream tax, unmeasured). Hard turn: progress within 3 s, existing 35 s cap. Boost rate at most 30% (DART: 15 to 48%).

**Children, teens, spoken, bare.** `answerStyleFor` (`backend/src/lib/turnMachine/research.ts:21`) already returns Instant for all four; Auto inherits it and runs no hidden draft for them. The hidden draft is never stored; only agree or disagree, tokens and milliseconds are logged (rule 6a).

**Max.** Never automatic: the swap takes minutes and pushes everyone's chat to the Reduced 4B. A person who already holds the lease gets Max as Auto's top rung; otherwise a chip offers it when a boosted answer still fails a check.

## 3. Coding twin (all documented practice)

1. Tests are the exit, then two repair rounds, the second in a fresh context (pi-lane today).
2. **Add:** before the planner, one fresh second attempt chosen by the tests. DART gained most this way (plus 12 to 22 points on HumanEval at 14B and 32B, inflated because gate and grader shared tests) [W].
3. **Escalate after two red runs:** the 177B writes a diagnosis and plan from the brief, failed diff and failing output; the 27B applies it. Queue failures and run the planner over all of them in one lease window. Then `TOO_BIG` or Codex.

Escalate on failure only; do not predict difficulty up front.

## 4. Smallest test, under one hour

One pi-lane script; no UI, no judge, resident 35B only.
- **Items:** 60 hard reasoning items with gold answers (public set), 60 long-tail short-answer facts with gold, 40 of Jesse's real fair turns (unlabeled).
- **Arms:** two no-think drafts at temperature 0.7; one thinking run at 2,000 tokens, sent as `thinking_token_budget` to Splash (D22). About 45 engine minutes [E].
- **One run gives:** the ceiling (think minus no-think, McNemar); accept rate and precision of agreeing drafts; the gate simulated offline per item, so "gated vs fixed" needs no further run; boost rate on real turns; two-stream speed.
- **Pass lines, written first:** gated accuracy within 2 points of always-think; at least 40% fewer thinking tokens; accepted precision at least 85%; boost rate at most 35%; two-stream tax at most 25%.

**Expected gain.** Always-think over never-think is plus 9 points on MATH-500 at 8B (76.6 to 85.6); the gate keeps that and saves 32 to 73% of thinking tokens [W]. For the 35B I expect plus 5 to 15 points on the reasoning stratum, about zero on everyday chat, low single digits on the whole mix [E]. Most of it comes from thinking being on at all: today it is off by default and its budget is ignored.

## 5. Is section 3c statistically honest?

Mostly not (40% ties assumed) [C].
- **Rung 1 (20 prompts, margin 5):** false-keep 10%, fine for a screen. False-kill 77% at a true plus 10 net margin, 55% at plus 20, 31% at plus 30.
- **"10 straight prompts with no win":** fires 11% of the time in 20 prompts and 39% in 60 on a tied arm; for a speed item a tie is the pass.
- **"Under about 10 points, stop":** 60 prompts detect a true plus 10 only 58% of the time. DART's published thinking gain on MATH-500 is 9 points, so this line would likely kill thinking itself.
- **AUROC at least 0.70** with 15 positives in 60 has a standard error of 0.08.
- **Sweeps at 20 prompts per point** select on noise; **reusing the frozen sample on every rung** lets Rung 2 confirm Rung 1's noise.
- **R1:** 12 questions at 80% pass swing 1.4 questions per run. "V 2 of 3" passes 26% of the time when the true rate is still 1 in 3.
- **J3 and judge order:** 28 of 40 has a 95% interval of 55 to 82%. A 70%-accurate judge needs 6.3 times the samples; at 80%, 2.8 times. Order swaps flip most verdicts on hard items [W]; the rungs omit "both orders".
- **Max judge:** time unmeasured; while it holds the lease chat sits in Reduced, so no arm can be generated.
- **Forty items:** about 4 false survivors leave Rung 1; fine only with fresh prompts at Rung 2.

## 6. Corrected rapid protocol

**Step 0, once (about 1 hour).** Baseline against itself, new seed, 60 prompts: tie rate, null spread, judge flip rate. Jesse votes 60 pairs, not 40. A judge is trusted on small samples only at 80% agreement on decided pairs and at most 20% flips; otherwise judged preference needs 100 pairs or more.

**Sort items by metric; most need no judge.**

| Class | Items | Rung 1 | Rule |
|---|---|---|---|
| A mechanical (speed, cache, loops, refusals, format) | S1 to S8, C1, P2, A1, A2, J2 | 10 to 30 prompts, 3 interleaved repeats | Preset threshold beside the null spread |
| B gold answer, auto-graded | T1, B1, K1 to K5, C3, C4, A3, A5, J1 | 60 paired items | McNemar one-sided 0.10: 81% power at plus 15 points, 93% at plus 20, 5% false-keep. Plus 10 needs 100 to 150 items |
| C judged preference | P1, C2, C5, M1 | up to 60 pairs, both orders | Score rule below |
| D research | R2 to R9 | 12 questions, 3 runs per arm | Replay and rubric below |

**Score rule, class C** (Wald sequential test; a win counts only when both orders agree, else tie): plus 1 per win, minus 1.5 per loss; KEEP at plus 6, KILL at minus 4.5, PARK at 60 prompts. Simulated: no effect, keep 10%, kill 84%, 23 prompts on average; true plus 20, keep 64%, kill 25%; true plus 30, keep 90%, kill 7%. Half the sheet's false kills for a few more prompts.

**Small expected effects (under plus 10) skip the smoke test;** no 60-prompt run can see them. They join one overnight batch or are decided on prior and cost.

**Rung 2:** 60 to 100 fresh prompts, fixed size, one-sided 0.05; report only this effect. Forty items then yield about 0.2 false GOs.

**Rung 3:** hold back 60 of the 180, untouched earlier, for the final combined configuration.

**Sweeps:** the two extremes first; if they tie, stop. Otherwise successive halving: all arms on the same 20 prompts, drop half, 40 more on the survivors. **Ceiling tests:** on a hard stratum; stop only when the 90% upper bound is under 5 points.

**Research.** Rule 13 already asks for recorded search, 3 repeats and paired intervals. Replay recorded searches and pages for writer, notes and claim-check changes; live web for search-side changes only. Score a 10-point fact rubric per question, not pass or fail. Twelve questions by 3 runs is about 1 Max hour per arm; binary scoring sees 20-point changes, rubric about 10 [E]. Three baseline runs set the noise floor; claim only beyond twice it.

**Judge cost.** Class C compares two outputs of one model, so the resident 35B can judge Rungs 1 and 2, checked once against Max on 60 pairs [E]. Max judges Rung 3 only.

## 7. Order and automation

**Priority = P x G x R / C.** P: chance it passes (measured here 0.6, vendor 0.4, paper 0.3, estimate 0.2). G: gain on affected turns. R: share of real turns affected. C: machine minutes plus ten times Claude minutes, doubled for a rule change. Run first what changes other tests' meaning (D8, D22, Step 0), then sort. Example [E]: P1 scores 0.24 (0.6 x 10 x 0.8 / 20), T1 0.03, R3 0.002.

**Automate**
- `rapid/items.json`: class, metric, stratum, threshold and minimum worthwhile effect per item, written before the run.
- One runner applies the rule and writes the verdict; Claude never computes one.
- One ledger row: `ID | class | rung | n | W/L/T or gained/lost | effect, 90% interval | KEEP/KILL/PARK | first-token and total-time change | refusal change | length finishes | minutes | stop point | 3 worst prompt ids`.

## 8. Sheet edits (text only)

1. **B1 kill test:** replace the three steps (80 minutes) with section 4's single run and its pass lines.
2. **B1 evidence:** add DART's scope (math and code; chat untested; agreeing wrong drafts).
3. **B1 wording:** "never from the wording" contradicts its own search-rescue trigger, an embedding of the message.
4. **B1 missing:** screen design, boost-rate cap, trigger latency, inherited age and spoken gates, rule 6a logging, and that stream-then-amend is our invention.
5. **Merge T2, K2 and B1 step 2** (one signal, three tests). **D22 and F3 become B1 prerequisites.**
6. **Section 8, "whether ChatGPT still escalates":** reported off for paid tiers [W, secondary].
7. **3a:** plus 20% first token (about 80 ms) rules out any trigger that runs before the answer.
8. **3c:** replace Rung 1, early stop, sweep and ceiling with section 6.
9. **R1:** 3 runs per cell, rubric scores, replayed evidence, noise floor. **J3:** 60 votes, 80% agreement, flips at most 20%.
10. **A5:** add the fresh second attempt and the batched planner window.

## Not verified

Splash speed with two streams and its draft model in a batch. Max judge time. Every outside number (abstracts, most of the DART paper, search summaries). The ChatGPT rollback (one secondary article). Draft agreement on household prose. The 35B-as-judge shortcut.

Sources: https://arxiv.org/abs/2606.23181 https://arxiv.org/abs/2605.28398 https://arxiv.org/abs/2504.15895 https://arxiv.org/abs/2606.30852 https://arxiv.org/abs/2505.09388 https://arxiv.org/abs/2601.07206 https://arxiv.org/abs/2501.12835 https://arxiv.org/abs/2405.19261 https://arxiv.org/abs/2411.00640 https://arxiv.org/abs/2406.07791 https://platform.claude.com/docs/en/build-with-claude/adaptive-thinking https://ai.google.dev/gemini-api/docs/thinking https://openai.com/index/gpt-5-system-card https://help-lb.openai.com/en/articles/11909943-gpt-55-in-chatgpt https://www.notebookcheck.net/ChatGPT-stops-switching-to-Thinking-by-itself-on-Plus-and-Pro.1401634.0.html https://github.com/giveen/smallcode
