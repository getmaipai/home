# Final ruling: local model program (Fable, 2026-12-02)

Read-only; no engine run. Tags: [code] read in the repos today, [doc] vendor docs fetched today (current main, not the pin), [calc] computed here, [J] judgment. DS = decision sheet, H = hand-over report, EP = adopt-or-build report, FDB = Fable's boost review, b175 = Splash bench.

## 0. Bottom line

1. Astra is right on most facts. Of 23 criticisms checked against code, vendor docs or arithmetic: 19 accepted, 4 partly, none rejected. The rejections are in its plan and addendum (section 6).
2. One live bug is worse than any report said [code]: a thinking turn sends `max_tokens` = reply ceiling + 512 (`nodes/model.ts:243`), while the Stack writes the budget under a name Splash ignores (`supervisor.ts:345`), so the engine thinks up to its 2,000 default. Worst case the answer keeps under 100 tokens. Not confirmed by a run.
3. Vendor docs already answer three open questions: an over-window prompt gets HTTP 400 `context_length_exceeded`, no truncation (W3); the launch thinking budget is a default a request can exceed, so the Stack clamp stays (R1); Splash has `/v1/judgments` and `/v1/systemone`, so one-token scoring needs no logprobs (D23).
4. Codex is out until 15:36. Items 1 to 3 are small decided edits and existing scripts: Claude inline now. The rest queues.

## 1. Rulings on Astra's criticisms

| # | Astra's claim | Ruling | Evidence |
|---|---|---|---|
| 1 | DS section 1 states causes ("mostly search", "mostly serving") that no matched test supports | Accept | No matched run exists (D39). Wording changes, fix order does not |
| 2 | Chat ruler measures the wrong target (search label, teacher-forced history, 91 vs 241 words) | Partly | True as limits; the frozen sample is still the cheapest screen. P1 drops to TRY |
| 3 | b175 supports a narrow pin only; 0 of 10 leaves a 26% bound; empty answers with thinking are a product failure | Partly | Bound is right [calc: 25.9%], but both engines ran the same weights, template and sampling. The empty answers are the real finding (section 0, point 2) |
| 4 | D45 cannot be "leave" until Home proves its own allowlist | Accept, small | Splash doc: undeclared calls are returned under the name the model wrote; schemas are not validated [doc]. Home has an `unknown_tool` deny reason (`machine.ts:262`) [code]. Add one regression test |
| 5 | W3 to W6 run on pi-lane while section 2 forbids relying on it | Accept | DS section 2 table |
| 6 | G5, A5 and the B1 coding twin use a planner the sheet forbids | Accept | cgr line 64 and DS "Do not". pi-lane Max already is the 177B (D24), so the escalation points at itself. Fable's error (FDB section 3) |
| 7 | S2 and A4 name DRY, which Splash lacks | Accept | Splash accepts presence, frequency and repetition penalty only; no DRY or XTC [doc] |
| 8 | The field fix must reach `clampThinking` and `defaultThinkingOff` | Accept | Both key on `thinking_budget_tokens` (`codingWire.ts:125-180`; also `supervisor.ts:345`, `2731`) [code]. A correctly named field today skips the ceiling and gets thinking forced off |
| 9 | Splash already has a scorer (`/v1/systemone`, `/v1/judgments`) | Accept | `/v1/judgments`: 2 to 16 options, raw logits and probabilities; doc says scores are not calibrated confidence [doc] |
| 10 | Missing diagnostics: evidence survival, selective prediction, product completion, candidate recall before rerank | Accept three, partly one | Evidence survival and candidate recall are cheap and steer R2 to R4 and C3; completion metrics fold into receipts; selective prediction waits on B1 |
| 11 | DART does not validate B1 | Accept | Paper: the code gate runs drafts "against each problem's reference tests", so accepted code is correct "by construction"; on half the tests accept precision is 92.5 to 98.1%; thinking and answer are separate calls; chat untested [doc] |
| 12 | Streaming draft 1 defeats the gate; hold claims until the path finishes | Partly | Real risk, but Jesse's call, and moot while B1 is shadow only |
| 13 | "80 ms rules out any pre-answer trigger" is wrong | Accept | b175 first token is 13 to 42 ms; a one-token score on the cached prefix may fit. K3 is itself such a trigger |
| 14 | Router mode is multi-process; it does not newly enable logprobs | Accept | Vendor blog: "each model runs in its own process" [doc]. Helpers already run llama-server, which returns `n_probs` [doc] |
| 15 | "Delete translation and clamping" is wrong as a blanket | Accept | The launch budget applies only to a request that sets none (also the installed 1.3.2 help text); no ceiling flag exists [doc] |
| 16 | Failure-selected coding tasks bias the screen; 6 fixes and 1 regression is 0.0625 | Accept | [calc]. The "p under 0.05" claim is in cgh line 82. Rerun the baseline on the same subset |
| 17 | McNemar power and the 5% false-keep need discordance assumptions | Accept | [calc, n=60, one-sided 0.10] +15 net: 81% only at gain 20, loss 5; 70% at 25/10; 61% at 30/15. +20 net: 78 to 94%. False keep about 7% |
| 18 | The class C score is not automatically a Wald test | Partly | It is an SPRT for 40% ties and a +20 alternative [calc]; FDB's numbers reproduce. At 20% ties a true +20 keeps 51% and is killed 43%. The assumptions were never stated |
| 19 | Do not stop a sweep when endpoints tie | Accept | A middle budget can win |
| 20 | B1 cannot certify a 2-point margin on 120 items | Accept | Zero harms in 120 leaves 2.5% [calc] |
| 21 | 12 questions by 3 runs are 12 clusters | Accept | Report paired differences |
| 22 | Inspect bridges cover non-Python agents | Accept | Sandboxed agents "can be written in any language" [doc]; a solver can also call the dev hub over HTTP [J] |
| 23 | Boost rate 30% vs 35% | Accept | DS B1 Triggers vs pass line |

## 2. Reconciled plan (12 items)

Rule on pi-lane: no benchmark and no unreviewed work on pi-lane Max until W1 to W6. Items 1 to 3 (W1, W3, W4) are Claude inline. After them pi-lane may make test-gated edits (item 4), diff read by Claude. Benchmarks start after item 4.

| # | Item (DS ids) | Owner, when | Min | Kill test and pass line | Verdict |
|---|---|---|---|---|---|
| 1 | Effective requests and answer headroom (W1, D3, D4, D22, D25, D27, P2) | Claude inline, now | 60 | Chat and coding wires, stream and not, 2 budgets, 2 samplers, off mode. Pass: reasoning tokens within 10% of each budget, sampling echoed, 0 when off, 0 empty or `length` answers in 20 thinking turns | GO |
| 2 | Coder window (W3, W4) | Claude inline, now | 25 | One 33K-token request confirms the 400. Set Pi to 32,768 minus the reply cap, compaction near 24K. Pass: 4 long tasks, 0 context errors, requirements kept after compaction | GO |
| 3 | Roll out the 1.7.5 chat pin with item 1; D8 and sampling audit (S1, S2, D8) | Claude inline, now (existing bench script, STACK MANAGEMENT session) | 30 | 20 adult prompts, thinking on and off: 0 refusals, 0 empty. Raw engine vs through the Stack, presence 1.5 vs 0, thinking off, 512 answer tokens. Pass: the 149 vs 255 to 415 gap located; presence 0 kept if 15% faster with no more loops | GO |
| 4 | Receipts and pins (W5, W6, W7) | pi-lane, after 1 and 2 | 90 | Receipts name model, engine, window, sampling, fallback; REFUSED and BLOCKED apart; an all-attempts rate; 3 real smoke tasks pass | GO |
| 5 | Minimal Inspect runner (R7; replaces building 0.1 and 0.2) | Codex, after 15:36 | 60 | 12 chat cases, 3 coding tasks, one planted failure. Pass: same verdicts on rerun; logs carry `finish_reason`, timings, cached tokens; a config change is never served from cache. Fail: build the thin runner | TRY |
| 6 | Matched coding baseline and one harness crossover (W8, G1, G4) | Codex after 15:36 (W8, Luna arm); pi-lane local arm | 60 per arm | 15 identical tasks, Luna low vs local Max, local arm twice. Pass: repeat noise at most 2 tasks. Crossover GO at +3 of 15 within 1.5x time | GO |
| 7 | Coder sampling, then stock weights (G2, G3) | pi-lane, after 4 and 6 | 45 each | One variable at a time, thinking fixed, baseline rerun on the same subset. G2: +2 tasks, no new loops. G3: pass at least equal, median time down 30%, same server settings | G2 GO, G3 TRY |
| 8 | Evidence survival on 6 recorded research failures (new) | pi-lane, after 4; Claude reads one table | 60 | Replayed pages: fact fetched, noted, given to the writer, asserted, cited. If 4 of 6 lose a fetched fact: R4 GO, R2 and R3 parked. If never fetched: search recall first | GO |
| 9 | Cache and contention after 1.7.5 (C1, S5, hand-over R4) | pi-lane, after 3 | 30 | 10-turn replay logging `reuse_end`, `reuse_end_tokens`, `lost_state`. Pass: first token from turn 2 down 30%, recent facts kept, p95 no worse with a helper running | GO |
| 10 | Scorer and candidate recall (K5, J1, C3) | pi-lane | 45 | 60 labeled claim rows, some contradicted but relevant: `/v1/judgments` on the 35B vs the 4B judge. Pass: precision 20 points over 33.3% at equal recall; candidate recall before rerank at least 90%, else fix retrieval first | TRY |
| 11 | Thinking sweep, then B1 offline shadow (T1, B1) | pi-lane, after 1 | 45 | 60 gold reasoning items at off, 1,500, 4,000. T1 pass: +10 over off (McNemar 0.10). B1 continues only if gated matches fixed thinking at equal wall time counting both drafts, accept precision 85% on unseen gold | T1 GO, B1 WATCH |
| 12 | Step 0 and presentation (P1, J3) | pi-lane; Jesse's 60 votes | 60 + 20 | Votes include planted clear wins and losses. Rule thresholds set from the measured tie rate. P1 judged in Home's renderer, both orders | TRY |

Order resolved: Astra's headroom, window and evidence items move up (1, 2, 8). Its 4-task coding screens are rejected (repeat noise is about 2 tasks); the sheet's 15 stay. The 60 plus 40 task miner waits for item 6 to show a gap. B1 drops to shadow only. G6, G7, G8 wait for item 6's failure tags.

## 3. Hand over and retire: final verdicts

| Row | Final | Reason |
|---|---|---|
| R1 thinking | AFTER TEST, partial (was NOW) | Fix the name everywhere; keep the ceiling clamp and off-mode default. Retire only the `?? 2000` fallbacks. Net about -20, not -95 |
| R2 sampling | AFTER TEST | `--sampling-default` exists on main [doc]; confirm on the 1.7.5 pin with `--help` (the installed 1.3.2 lacks it). Splash's Qwen default is 1.0, 0.95, top_k 20, no penalties, so presence 1.5 must be set explicitly. Decide after item 7 |
| R3 idle release | AFTER TEST | Release returns 409 `engine_busy` [doc]; the governor keeps authority |
| R4 cache fields | NOW, observation | Inside item 9. Zero lines |
| R5 helper router | WATCH (was AFTER TEST) | One child process per model, a second evictor beside the governor, no new logprobs |
| R7 eval runners | AFTER TEST, first | Item 5. Home arms can be reached by HTTP or subprocess |
| R8 GEPA | WATCH | Needs 150 or more labels and a split |
| R14 launcher | SKIP (was AFTER TEST) | `splash pi` only connects an installed agent to a running port; no start, warm-up or retry [doc]. The -130 lines do not exist |
| R6, R9 to R13, R15, R16 | KEEP | As H. Readability and SQLite FTS5 only as arms in items 8 and 10. Astra's R12 transport pilot is rejected: no user gain, the pin is the trust anchor |

Order: R4, R1 partial, R7, R2, R3. Retirable net falls from about 1,015 to about 530, 410 of it dev-only eval code.

Parity tests. R1, R2: the item 1 matrix plus omitted, null, zero, oversized and conflicting budgets and minor off-mode; compare the engine's effective controls and paired quality, not equal output at a seed. R3: busy release, in-flight cancel, governor eviction under media pressure, process-tree memory. R7: as item 5, both judge orders.

Retirement rule (final): (1) write the intended behavior first, then test old and new against it; old equals new can preserve a bug, as R1 shows; (2) one row per commit, deletion separate from the switch; (3) the old path stays behind a setting for one release with a named removal date, except code known to be broken; (4) spec first for R2; (5) a test that cannot fail does not count. Astra's heavier failure and soak tests apply only to R3 and R5.

## 4. Sheet repairs (text edits)

1. Section 1: both "is mostly" claims become working hypotheses.
2. Section 2 rule: use the pi-lane rule above; W3 and W4 runner becomes C.
3. W1: add "also `clampThinking`, `defaultThinkingOff`, `supervisor.ts:2731`; Messages `budget_tokens` floor is 1,024; `max_tokens` = reply ceiling plus the budget sent".
4. W2: add "Splash's Qwen default is already the card thinking set; arm is pin vs default, thinking fixed".
5. W3, D28: "cause unknown" becomes "vendor doc: over-window prompts return 400, no truncation; confirm in 5 minutes".
6. D3, D4: add the headroom bug from section 0 point 2; triage FF.
7. 3a: delete "which rules out any trigger that runs before the answer"; add "raw engine under our flags: 255 to 415 tok/s (b175, reasoning text)".
8. 3b: "0 of 10" becomes "20 to 30 prompts, paired, thinking on and off, empty answers counted as failures".
9. 3c class B: use row 17's figures; add "coding: rerun the baseline on the selected subset; 6 and 1 is p = 0.0625, a screen".
10. 3c class C: add "assumes 40% ties, +20 alternative; set thresholds after Step 0". Sweeps: "two extremes and one middle; a tie parks".
11. B1: one boost-rate number; pass line as item 11; evidence line adds "code gate read the grading tests"; verdict WATCH, shadow only.
12. B1 coding twin, G5, A5: delete the 177B planner; keep "one fresh second attempt chosen by visible tests"; pass@2 on hidden tests is an oracle number.
13. S2, A4: remove DRY; A4 becomes "repetition stop in the Stack stream plus a `repetition_penalty` arm".
14. D23, K2, K5, section 6 item 9: "Splash `/v1/judgments` and the llama-server helpers already score options; uncalibrated"; drop rule question 9.
15. D45: "L" becomes "L for the engine; one Home regression test, FF".
16. Section 10: router becomes "one child process per model; WATCH"; "delete the Stack's translation layer" becomes "fix the name, keep the clamp"; Kapitsa "only if D8 shows the engine is the limit".
17. Section 11: R1, R5, R14 and the total as in section 3.
18. Section 9: first wave is Claude inline (W1, W3, W4).

## 5. Jesse's decisions, ranked by gain

1. May stock (not abliterated) weights serve coding leases only? Reported 1.5 to 2.5x faster, unproven until item 7.
2. Luna budget for the matched baseline: about 120 runs, then 40 a month.
3. Confirm the 3a speed budgets (+20% first token, +25% total).
4. Cast 60 blind votes (about 30 minutes); every judged item waits on them.
5. Persistent cache on hub disk (SPLASH-DISK-01), after item 9; needs deletion and temporary-session behavior.
6. Rule 1 scope, only if K3 or B1 survive.

Drop for now: router migration, oMLX, Kapitsa, GEPA (I1, G10), the gpt-oss verifier, parallel research workers (R3), C2, C4, C5, M1, G9, S4, S7, Rung 3, the B1 screen design, OpenTelemetry, speech and download handovers, rule questions 2, 5, 7, 9, "Luna plans, local executes".

## 6. Who was wrong

**Astra, wrong or over-cautious**
- Four-task coding screens cannot beat noise.
- The addendum adds ten handover candidates "if present" with no diagnosed benefit, against its own rule to wait for a bottleneck.
- A failure-injection suite and release-cycle soak for every 20 to 50 line retirement is too slow. R12 transport and R14 save nothing.
- It left context overflow, budget precedence and the scorer endpoints unchecked; vendor docs answer all three. It missed the headroom bug.

**Earlier reports**
- FDB (Fable): the planner twin; the "80 ms rules out" claim; power quoted at the best-case discordance; unstated tie assumption; "extremes tie, stop"; DART's "13 of 14" counts code pairs whose gate read the grading tests; the EMNLP venue is not on the arXiv page.
- EP (Opus): router "one process"; logprobs as a router gain; "the ceiling becomes a launch flag"; `splash pi` replacing warm-up; "our launch may be leaving speed" (b175: 255 to 415 tok/s raw under those flags).
- H: R1 HAND OVER NOW, R14's -130 lines, "outputs equal at seed" as parity. cgh: "sign test p under 0.05" for 6 and 1.
- DS: lost the `/v1/judgments` lead that the decision-models report had right.

## 7. Not verified

Nothing ran on an engine. Vendor docs are current main, not the 1.7.5 pin: `--sampling-default`, `/v1/judgments` and the overflow 400 each need a one-minute check. DART details come from a summary of most of the paper.

Sources: https://arxiv.org/html/2606.23181v4 https://huggingface.co/blog/ggml-org/model-management-in-llamacpp https://raw.githubusercontent.com/ggml-org/llama.cpp/master/tools/server/README.md https://raw.githubusercontent.com/incoai/splash/main/docs/api.md https://raw.githubusercontent.com/incoai/splash/main/docs/server.md https://inspect.aisi.org.uk/agent-bridge.html
