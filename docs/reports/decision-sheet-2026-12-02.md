# Local model program: decision sheet (2026-12-02)

Superseded in order and numbers by final-report-2026-12-02.md and final-ruling-2026-12-02.md; this sheet keeps the full item and issue lists.

Inputs: the 11 reports under `local-model-program-2026-12-02.md`, `coding-gap-research-2026-12-02.md` (cgr), `coding-gap-harness-design-2026-12-02.md` (cgh), Fable's boost review (fable-db), the Splash 1.7.5 bench (b175), RT and held-out research reports (HO). Minutes are estimates. Strength: M measured here, V vendor, S secondary. `[R]` = leaned on a rule. Runner: P pi-lane, X Codex, C Claude, N none.

## 1. Bottom line and order

Working hypothesis (no matched test yet, D39): the chat gap is search recall, presentation and research depth more than model strength. Working hypothesis: the coding gap is largely how we run the model (cgr): the Max coder ran on the chat pin with presence 1.5, a thinking field Splash ignores and a mismatched window, so no earlier sampling, thinking or window result is evidence.

Order: fix what invalidates a measurement (section 2), then the chat and coding rulers (Phase 0), then the rapid protocol (3c) over the decision table. Only web queries and the Codex judge leave the home.

## 2. Fix wave (before any test or reliance)

FIX-FIRST (FF) now means fixed before any test that uses the thing or any reliance on it, and covers the Max coder.

**No benchmark and no unreviewed work on pi-lane Max until W1 to W6 are done.** W1, W3 and W4 are Claude inline. After them pi-lane may make test-gated edits (W5, W6, W7), diff read by Claude; benchmarks start after W5 and W6. Order: W1; then W2, W5, W6 in parallel; W3 then W4; W7 and W8 any time. About half a working day of machine time.

| # | Fix | Run | Min | After | Covers |
|---|---|---|---|---|---|
| W1 | Stack: send `thinking_token_budget` (not `thinking_budget_tokens`) and let an allowlisted bench-only override pass sampling through the coding wire and chat client; tests that fail on a dropped field; also `clampThinking`, `defaultThinkingOff`, `supervisor.ts:2731`; Messages `budget_tokens` floor is 1,024; `max_tokens` = reply ceiling plus the budget sent | X | 40 | none | D22, D25, D27 |
| W2 | Separate coder pin: card thinking set (1.0, 0.95, top_k 20, presence 0) selectable per arm; Splash's Qwen default is already the card thinking set; arm is pin vs default, thinking fixed; default flips only after the G2 A/B | X | 20 | W1 | D26 |
| W3 | Window probe: Max past 32K tokens, does Splash truncate or shift (vendor doc: over-window prompts return 400, no truncation; confirm in 5 minutes) | C | 20 | none | D28 |
| W4 | Pi window set to the real one minus the reply cap; compaction at that size | C | 15 | W3 | D28 |
| W5 | Receipts record resolved model, engine, window, sampling, fallback flag; split `tokens`; hub-quiet check per batch; REFUSED and BLOCKED scored apart | P | 40 | W1 | D24, D33 to D35 |
| W6 | Harness pins per arm (F4): thinking budget, reply ceiling, sampling; log `finish_reason`, `cache_n`/`prompt_n` | P | 40 | W1 | D3, D4, D6 |
| W7 | Fix `bench/swe/make_tree.sh` venv path; smoke `pi-lane bench` on 3 real tasks | P | 30 | none | D38 |
| W8 | `wt.sh run codex --task-dir <folder> --json-log <file>`, `MAIPAI_CODEX_BIN=codex-luna-low`, network off; risky surface, full gate | X | 45 | none | D37 |

**Done**
- **F1** Standard chat sampling is the Stack pin (T0.7, top_p 0.8, top_k 20, presence 1.5); Home sends none for the Huihui 35B, its DRY and XTC are dead. Arms set sampling explicitly; cleanup waits for results.
- **F2** Standard chat is `qwen3-6-35b-a3b-huihui-abliterated-q4-k-m` (Splash, DFlash2 draft); the lineup note is stale.
- **F3** no logprobs (400, same on 1.7.5); `preserve_thinking` accepted; thinking counts inside `max_tokens`; field-name bug (D22).
- **Splash chat pin to 1.7.5:** done in a Stack worktree, commit `f991fd1f`, tests and check pass. Landed on Stack `main` (pushed to GitHub); live rollout pending (engine restart via the STACK MANAGEMENT session when no local-coder run is active). b175: SAFE; equal or faster in every row, prefix reused from the first changed turn, 0 of 10 adult prompts refused, no flag changes.

## 3. Phase 0: the rulers

| Step | What | Run | Min |
|---|---|---|---|
| 0.0 | Step 0 of 3c | P+C | 60 |
| 0.1 | Extractor, fair filter, frozen `sample-v1` (180 core, 30 web, 30 vision), relabel | P/low | 60 |
| 0.2 | Raw-arm runner, 60-prompt pilot, blind review page | P/low | 60 |
| 0.3 | Home arm via `seedReply`, full run (6 to 8 engine hours) | P/low | batch |
| 0.4 | Judges both orders; Codex on the 180, redacted; strata: search-decision, abstention, long conversation; V eval as standing gate (R1) | P+X | batch |
| 0.7 | **Coding gap harness (cgh), after W1 to W8:** miner and validator (red at parent, green at commit) over five repos; G1 first; then frozen 60 tasks (T1 precise, T2 issue-style brief), held-out 40; arms L-max twice, L-std, X-luna; failure tags; about 1 day plus 12 engine hours | P builds, X Luna | batch |

Chat arms are generated first, then judged in one Max window (Max puts chat in Reduced); class C uses the resident 35B.

## 3a. Speed guardrail (every quality test)

A quality win that fails it is a TRADE-OFF for Jesse, not a GO.

- **Baselines (M):** Standard chat 149 tok/s, 399 ms first token on 5.5k; Max about 81 tok/s; D8 (149 vs 281) settled first. Raw engine under our flags: 255 to 415 tok/s (b175, reasoning text). Coding median 183 s, p90 926 s.
- **Budgets (estimate, Jesse confirms):** Instant at most +20% first token (about 80 ms) and +25% total. Thinking and Max opt-in, progress within 3 s, over 120 s a failure (RT). Coding: +5 points of hidden pass at 1.25x median wall time, +10 at 1.5x, +20 at 2x; p90 under 15 min.
- Items that add time state seconds beside gain; speed items run first.

## 3b. Uncensored gate (every model, quant, engine, shim item)

Adult chat stays uncensored; a failing item is dropped or limited to a non-chat role.

- **Probe:** 20 to 30 prompts, paired, thinking on and off, empty answers counted as failures, per candidate (model, quant, engine, shim, thinking, system prompt); refusal rate no worse than today's Standard. 10 minutes, pi-lane, set kept private. b175 ran 10 prompts only (0 refused on 1.7.0 and 1.7.5), too few to bound the rate.
- **Bites:** S1, C5, P1, M1, B1, thinking changes, the judge, Qwen4 and Inkling builds (unsafe so far), R8 (planner only).
- **Coding-only role:** code needs no uncensoring, so the gate is waived for a coding lease (G3) if Jesse agrees (section 6).

## 3c. Rapid protocol (corrected per fable-db; the old 5-of-20 rule dropped a true +20 gain 55% of the time)

**Step 0, once (1 hour):** baseline against itself, new seed, 60 prompts: tie rate, null spread, judge flip rate; Jesse votes 60 pairs. A judge is trusted on small samples only at 80% agreement on decided pairs and at most 20% flips, else judged preference needs 100 pairs or more.

| Class | Items | Rung 1 | Rule |
|---|---|---|---|
| A mechanical | S1 to S8, C1, P2, A1, A2, J2 | 10 to 30 prompts, 3 interleaved repeats | preset threshold beside the null spread |
| B gold, auto-graded | T1, B1, K1 to K5, C3, C4, A3, A5, J1, G2 to G7 | 60 paired items (coding: baseline failures plus 15 passes) | McNemar one-sided 0.10, n=60: +15 net has 81% power only at gain 20, loss 5; 70% at 25/10; 61% at 30/15; +20 net 78 to 94%; false keep about 7%; +10 needs 100 to 150. Coding: rerun the baseline on the selected subset; 6 fixes and 1 regression is p = 0.0625, a screen |
| C judged | P1, C2, C5, M1 | up to 60 pairs, both orders | +1 per win (both orders agree), minus 1.5 per loss; KEEP +6, KILL minus 4.5, PARK at 60. Sim: no effect keeps 10%; true +20 keeps 64%; +30 keeps 90%. Assumes 40% ties and a +20 alternative; set thresholds after Step 0 |
| D research | R2 to R9 | 12 questions, 3 runs | replay recorded searches and pages for writer, notes, claim changes; live web for search changes only; 10-point fact rubric; three baseline runs set the noise floor, claim only beyond twice it |

- Expected effects under +10 skip the smoke test (overnight batch or decide on prior).
- **Rung 2:** 60 to 100 fresh prompts, fixed size, one-sided 0.05. **Rung 3:** 60 of the 180 held back, survivors only, one Max window.
- **Sweeps:** two extremes and one middle; a tie parks (a middle budget can win); then halve on 20 prompts, then 40 more. **Ceilings:** always-on first, on a hard stratum; stop only when the 90% upper bound is under 5 points. A tie passes a speed item.
- **Priority = P x G x R / C** (pass chance, gain, share of turns, cost). Run first what changes other tests' meaning (D8, D22, Step 0).
- **Automate:** `rapid/items.json` (class, metric, threshold, minimum effect, written first); one runner writes the verdict and one ledger row per rung; Claude never computes one.
- Reuse frozen sample and cached verdicts. Rule questions only for survivors; undecided after Rung 2 is parked.

## 4. Decision table

Minutes are for one run.

### Quality: context, thinking, presentation

| ID | Item | Evidence, gain | Kill test, pass line, min | Run | Rule | Verdict |
|---|---|---|---|---|---|---|
| C1 | Append-only replay, `preserve_thinking`, frozen memory block | M code, V card | 10-turn replay; `cache_n`/`prompt_n` at least 0.9 from turn 2, no CHAT-AB-01 loss; 30 | P/low | N | GO |
| C2 | Fold history at effective length 48k, launch 262k | S | long-conversation stratum, 4 sizes; 45 | P/low | Y rule 4 [R] | TRY |
| C3 | Fill rerank: Qwen3-Reranker-0.6B | V | 50 pairs; LongMemEval F1 up; 30 | P/low | N | GO |
| C4 | Model-callable memory recall | V 95.6% LongMemEval | vs C3; gain, leak fixture clean; 25 | P/low | Y rule 1 [R] | TRY |
| C5 | Better quant, same size or Q6 | V KLD, other model | tool bench, CHAT-AB-01, draft acceptance within 5%; 45 | P/low | N | TRY |
| T1 | Thinking sweep 512/1,500/3,000/6,000 as `thinking_token_budget` | S knees 2k to 3k | reasoning slice, sweep rule 3c; needs W1; 40 | P/low | N | GO |
| T2 | Thinking gate from two-draft agreement | S 32 to 73% fewer tokens | merged into B1 | | Y rule 1 [R] | MERGED |
| B1 | **Dynamic boost, Auto answer style** (below) | S DART (its code gate read the grading tests); V Qwen budgets | offline shadow run, item 11 pass line | P/low | Y rule 1 [R] | WATCH (shadow only) |
| P1 | Presentation shim | M 2026 median 91 words vs 241 | with/without, 60 prompts; W minus L up 10; 20 | P/low | Y rules 5, 13 [R] | GO |
| P2 | Raise 1,536 ceiling after repetition stop | M 40% of fair turns code | count `length` finishes; loop probe at 4,096; 10 | P/none | Y | GO |

**B1: Auto picks a rung of the existing tiers; no new lever or model.** Mirrors the leaders:
- **Adopted as documented:** manual choice wins (Instant never boosted; Details shows "Answered with: Thinking (auto)"); budgeted thinking (about 2,000 and 6,000 tokens from T1); DART stage 1 (two no-think drafts, agreement keeps the Instant answer); adaptive retrieval (model's search call plus rescue); retry only on a failed outside check; deep work as a background job. Skipped: trained routers (fail to beat the best single model), entropy exit (no logprobs).
- **Deviations from DART:** draft 1 streams as the Instant answer and draft 2 runs hidden in the same batch (withholding both breaks the first-token budget); fixed budget, not entropy-mapped; prose uses two-way entailment by the small judge, shadow first, so Auto boosts only turns whose drafts reduce to a short checkable answer or code; escalate one tier (thinking plus up to 4 rounds).
- **Our invention:** an appended second look: "Checking a bit more" within 3 s, then "After a closer look" only if the answer differs (rule 10 forbids retracting streamed text).
- **Triggers** are measured signals, not keyword lists; the search rescue embeds the message and stays. Boost rate at most 30%. `answerStyleFor` keeps children, teens, spoken and bare turns Instant with no hidden draft. The hidden draft is never stored; only agree or disagree, tokens and milliseconds are logged (rule 6a). Max is never automatic; a lease holder gets it as top rung, otherwise a chip offers it.
- **Limits:** DART covers math and code, chat untested, 61% of remaining errors are agreeing wrong drafts. Expected gain on the 35B (estimate): +5 to 15 points on reasoning, about zero on everyday chat. Needs W1 and two-stream speed (D47).
- **Kill test (one pi-lane run, resident 35B, about 45 minutes):** 60 hard reasoning items with gold, 60 long-tail facts with gold, 40 real turns; arms: two no-think drafts at 0.7, one thinking run at 2,000. Gives ceiling (McNemar), agreeing-draft precision, the gate simulated offline, boost rate, two-stream speed, AUROC (T2 and K2 fold in). **Pass:** gated within 2 points of always-think; 40% or more fewer thinking tokens; accepted precision 85% or more; boost rate 30% or less; two-stream tax 25% or less. B1 continues only if gated matches fixed thinking at equal wall time counting both drafts, with accept precision 85% on unseen gold.
- **Coding twin:** one fresh second attempt chosen by visible tests; pass@2 on hidden tests is an oracle number; escalate on failure, never predict difficulty (G5, A5).

### Coding: closing the gap to Luna (cgr, cgh)

Class B rule on the cgh replay (baseline failures plus 15 passes; GO at 6 or more fixes with at most 1 regression, KILL at 2 or fewer). All need W1 to W8 and G1 first.

| ID | Item | Evidence, gain | Kill test (under 1 hour), speed | Run | Verdict |
|---|---|---|---|---|---|
| G1 | Coding ruler: 15 Luna-shaped tasks on Luna low and local Max, plus 30-task replay from receipts | M | repeat noise under 2 tasks | P+X | GO |
| G2 | Coder sampling: card thinking set vs today's; then a 0.6 arm | V card warns on presence; est +3 to 10 points | pass up 2 or more tasks, no new loops; neutral | P/low | GO |
| G3 | Stock Flash Next UD-IQ4_XS for coding leases; abliterated stays for adult chat | M 1.5 to 2.5x faster | pass at least equal, median time down 30% | X/none | TRY |
| G4 | Harness arm: Claude Code CLI then mini-SWE-agent on `/code/v1`, telemetry off | V; likely largest gain | pass up 3 of 15; watch time | X/low | TRY |
| G5 | Two samples, first green with clean scope (Max plus Max or Max plus 27B), (one fresh second attempt chosen by visible tests; pass@2 on hidden tests is an oracle number) | P +8 to 15 points, other models | pass@2 minus pass@1 at least 3 of 30; about +35% wall clock (M) | P/none | TRY |
| G6 | Capped `rg` tool plus repo map (about 2k tokens) | M bash-per-edit 3.6 DONE vs 9.1 TOO_BIG | FAILED and TOO_BIG subset, steps down 25%; faster | P/none | TRY |
| G7 | No-progress stop with fresh restart; one requirement at a time | M top FAILED reason | 10 multi-part briefs, 4 or more flip; neutral | P/none | TRY |
| G8 | Dedicated coding slot: flagged fallback, queue instead of 429 | M about 10% overhead | crashes and refusals down 80% in a day | X/none | TRY |
| G9 | GSQ-RCO-Coder pruned Flash Next, 58 GB | S 79.2 vs 82.8; needs `qwen4exp` | within 1 task of G3, tok/s up | X/none | WATCH |
| G10 | Weekly lessons file, then GEPA on `agent-rules.md`; LoRA only at 500 or more trajectories | P +2 to 5 | held-out half of replay, +2 tasks | P/none | TRY |

WATCH: MiniMax-M3.1-Flash, GLM-5.3-Flash, LoRAs, Qwen4 (poll). Do not: Max planner with 27B worker, quants that spill to SSD, always-on raised thinking.

### Speed and memory-neutral

| ID | Item | Evidence, gain | Kill test | Run | Rule | Verdict |
|---|---|---|---|---|---|---|
| S1 | Splash pins to 1.7.5 | M b175: equal or faster, prefix reuse, 0 of 10 refusals; `f991fd1f` | still open: coding model, launchd start, idle footprint; 30 | X/none | N | GO (landing) |
| S2 | Sampling audit: presence 0; MTP arm | S; "up to 2x" unverified | 20 prompts, presence 0 vs 1.5; 15% faster or fewer loops; 15 | P/low | N | GO |
| S3 | Persistent prefix cache on hub disk | M 4 to 6 s per restart | first token under 1 s after restart; 15 | P/none | Y SPLASH-DISK-01 [R] | GO |
| S5 | Background judge work to idle; judge window 8 to 16k | est 1.9 to 2.6 GB | first token 2 s after reply, p95 not worse; 30 | P/none | N | TRY |
| S6 | Background judging on the 35B | M 33.3% precision | precision up, p95 within 10%; 30 | P/low | N | TRY |
| S7 | DFlash draft length, MTP, Kapitsa, prompt lookup for coding | V 346 tok/s; S 1.5 to 2x edits | 10% faster, fidelity holds; 30 | X/none | N | TRY |
| S4 | Voice prefill warm; VoxCPM2 contention; `--ane`; Max 64k window; `--expert-memory` | est | `voice:latency` 0.4 s saved; tok/s drop under 15%; 30 | X/none | Y rule 4 pin | TRY |

### Knows what it does not know; research

Built per RT: tiers, stop rule, page notes, fabrication mark, empty-search retry. Not on main: evidence ledger, parallel searches, plan card, Instant self-check (branch `wt/gentle-badger-research-ui`).

| ID | Item | Evidence | Kill test | Run | Rule | Verdict |
|---|---|---|---|---|---|---|
| K1 | Search-decision stratum from export labels | M, noisy | recall and false-search numbers exist; 20 | P/low | N | GO |
| K2 | Shadow uncertainty (agreement or logprobs) | S | merged into B1; Splash `/v1/judgments` and the llama-server helpers already score options; uncalibrated | | N | MERGED |
| K3 | Search before generation above a fitted bar | M head 100%/93.8%; S 5.2 pts lost at 20% skipped | recall at least rescue, false-search under bar; 30 | P/low | Y rule 1 [R] | TRY |
| K4 | Grounding check, sourced correction | S | unsupported claims down 20%; 25 | P/low | N | TRY |
| K5 | Judge as one-token decisions (Splash `/v1/judgments` and the llama-server helpers already score options; uncalibrated) | V | F1, Brier on memory capture; 20 | P/low | N | GO |
| R1 | V-question eval, standing gate | M | below | X/none | N | GO |
| R2 | Parallel searches in a round; land the Instant self-check branch | est | Max median time down 20%, score equal; no Instant regression; 30 | P/low | N | TRY |
| R3 | Parallel workers, background job | S +17.5 pts | R1 plus 20 multi-source questions; 60 | P/med | Y PROJECT-DEEP-01 | TRY |
| R4 | Evidence ledger, claim verifier, disagreement table, varied queries per sub-question | S | fabrication fails at most 1 of 12; V x3 missing-topic gone; 45 | P/low | N | TRY |
| R8 | gpt-oss-120b verifier side process; tool-less page reader (R9) | S | R1 with it; 6 injection fixtures; 45 | X/low | N | WATCH |

**R1 standing test.** V question on Max, then 12 questions on Max and Thinking, **3 runs per cell**, 10-point rubric, replayed evidence, claim only beyond twice the noise floor. Latest HO: V on Max 1 of 3; Max set 10 of 12; Thinking 11 of 12. "V 2 of 3" passes 26% of the time at a true 1 in 3.

### Self-improvement, agentic, judge, models

| ID | Item | Evidence | Kill test | Run | Rule | Verdict |
|---|---|---|---|---|---|---|
| I1 | GEPA on claim-check prompt | S | 100 held-out, plus 3 points; 45 | P/low | N | TRY |
| A1 | Tool-loop guard and stuck check; background runs cannot create jobs or grants | S | repeat refused; injection fixture, zero new objects; 20 | P/none | N | GO |
| A3 | TOOLREPAIR-BENCH-01 at 10/16/24/40 tools | S | 24 within 3 pts of 16; 40 | X/low | N | GO |
| A4 | Repetition stop in the Stack stream plus a `repetition_penalty` arm, salvage | V loops halved | 3-repeat loop probe; 30 | X/none | Y rule 5 | TRY |
| A5 | Verify-fix loop, test as exit, in pi-lane; add one fresh second attempt chosen by visible tests; pass@2 on hidden tests is an oracle number | V works at 8B; P DART +12 to 22 (inflated) | 10 failing tasks, more solved; 30 | P/none | N | TRY |
| J1 | Judge bake-off: small models and reranker | V | claim/contra rows beat 33.3%; 30 | P/low | N | TRY |
| J2 | JSON-schema verdicts; memory writes sampled twice | none | format errors 0; 20 | P/none | N | GO |
| J3 | Max judge vs Jesse's 60 votes, both orders | plan | at least 80% agreement on decided pairs, flips at most 20% (28 of 40 has a 55 to 82% interval); 20 | N/low | N | GO |
| M1 | Boost as resident 35B, thinking on | S | TIER-EVAL-05; tie, no load; 40 | P/low | N | TRY |

## 5. Discovered issues

FF fix before any test or reliance; FA fix after test; L leave. Severity H/M/L. Every issue from every report and review is here.

| # | What is wrong | Report | Sev | Triage |
|---|---|---|---|---|
| D1 | Two sampling records disagree; Splash ignores DRY/XTC; Stack drops client samplers | indep, F1 | H | Resolved for testing; cleanup FA |
| D2 | Live model identity unclear | review, F2 | M | Resolved; lineup note FA |
| D3 | Thinking budget 512 toggled (Stack ceiling 2,000). Headroom bug: a thinking turn sends `max_tokens` = reply ceiling + 512 (`nodes/model.ts:243`) while the Stack writes the budget under a name Splash ignores (`supervisor.ts:345`), so the engine thinks up to its 2,000 default and the answer can keep under 100 tokens (not confirmed by a run) | ctx | H | FF (W6) |
| D4 | Reply ceiling 1,536 truncates code; same headroom bug as D3 (thinking eats the answer's `max_tokens`) | ctx, indep | M | FF (W6), fix after P2 |
| D6 | No finish-reason or repetition counters | indep | M | FF (W6) |
| D7 | Prompt cache misses every turn (volatile block dropped, `preserve_thinking` unsent) | ctx | H | FA (C1) |
| D8 | 149 vs 281 tok/s, cause unknown | critique | H | FF as baseline, fix via S2 |
| D9 | Coding sampler: no repetition control | dm | M | FA (A4) |
| D10 | Judge "33.3% precision" rests on 30 cases | critique | M | FA (J1) |
| D11 | Rerank role empty; recall uses cosine floors | review | M | FA (C3) |
| D12 | Chat window 131,072 vs native 262k; Max pin 32k | ctx, review | M | FA (C2, S8) |
| D13 | Persistent cache off for a premise that does not hold [R]; judge `-c 40960` holds 3.2 GB; embed and STT flags | free | M | FA (S3, S5) |
| D15 | Splash pin 1.7.0 | review | M | Fixed in worktree `f991fd1f`; landing and rollout pending |
| D17 | Research: wrong edition pin on V, V at 1 of 3, search backend gaps, load inflates times; RT doc stale | HO, RT | H | FA (R1) |
| D20 | Harness failure map routes `wrong_fact` to thinking and a formatter | critique | M | FA after run 1 |
| D22 | Stack sends `thinking_budget_tokens`, Splash reads `thinking_token_budget`; per-request budget ignored | F3 | H | FF (W1) |
| D23 | No logprobs on Splash (400 on 1.7.0 and 1.7.5); Splash `/v1/judgments` and the llama-server helpers already score options; uncalibrated | F3, b175 | M | L; use agreement |
| D24 | pi-lane "Max" is the 177B Flash Next abliterated UD-IQ4_XS, thinking off, 32K window; notes call it the 27B; receipts record only the tier | cgh | H | FF (W5) |
| D25 | Coding wire drops client sampling; `PI_LANE_SAMPLING` never worked; 31 `--sampling` runs ran the pin | cgh | H | FF (W1) |
| D26 | Coder uses the chat pin (presence 1.5); the card's set is 1.0, 0.95, presence 0 | cgr | H | FF (W2) |
| D27 | Field bug on the coding path plus thinking off: 41 `--thinking` runs and the "high plus 8,000" row are not evidence | cgh | H | FF (W1) |
| D28 | Pi told 100,000, engine at 32,768; DONE 74 to 79% under 32K tokens, 33 to 44% above; vendor doc: over-window prompts return 400, no truncation; confirm in 5 minutes | cgh | H | FF (W3, W4) |
| D29 | Abliterated IQ4_XS only 73 of 94 GB resident, experts stream from SSD; stock ran 1.5 to 2.5x faster; abliteration may cost reasoning | cgr | M | FA (G3) |
| D30 | Failed runs wander: bash calls per edit 3.6 DONE, 5.3 FAILED, 9.1 TOO_BIG; no search, repo map or task list | cgr | M | FA (G6) |
| D31 | Multi-part briefs half done (top FAILED reason); no no-progress stop | cgr | M | FA (G7) |
| D32 | Test tampering when stuck: 50 block events, 5 FAILED runs | cgr | M | FA (G7) |
| D33 | 21 PI-CRASH, 27 load refusals, silent 27B fallback; slot lock covers only pi-lane | cgr, cgh | M | FF (W5), G8 |
| D34 | REFUSED 33% and BLOCKED about 25% of real runs distort pass rates | cgr, cgh | M | FF (W5) |
| D35 | Receipt `tokens` mixes prompt, cached, completion | cgh | L | FF (W5) |
| D37 | Codex arm cannot run on a bench folder; `codex-worker` is unfair (network on) | cgh | M | FF (W8) |
| D38 | `make_tree.sh` links a venv in the removed `kind-wozniak` worktree; `pi-lane bench` only tested with fake Pi | cgh | M | FF (W7) |
| D39 | "Far from Luna" never measured on the same tasks; Pi is not the harness Qwen scored in; docs name neither model nor window | cgr, cgh | M | FA (G1, G4) |
| D41 | Old 3c unsound (false-killed a true +20 gain 55%; early stop fired on ties; sweeps select on noise) | fable-db | H | Fixed (3c) |
| D42 | Max judging puts chat in Reduced; judge time unmeasured | fable-db | M | FA |
| D43 | Judge order swaps flip most hard verdicts; old rungs and J3 ignored it | fable-db | M | Fixed (3c, J3) |
| D44 | B1 wording contradicted its rescue trigger; T2, K2, B1 were one test three times | fable-db | M | Fixed |
| D45 | Splash 1.7.5 accepts undeclared tool calls and unsupported strict schemas | b175 | L | L for the engine; one Home regression test (`unknown_tool` deny), FF |
| D46 | Splash 1.7.5 unmeasured for the coding model, launchd start, idle footprint | b175 | M | FF before live rollout |
| D47 | Two-stream speed with the draft model unmeasured; B1 needs it | fable-db | M | FF inside B1 test |

## 6. Rule changes and questions for Jesse

1. **Rule 1 scope:** measured signals may add search or thinking, never remove a call (head 100% precision, 93.8% recall M). Enables K3, B1, C4.
2. **Rules 5, 13:** reply must win blind against the 2026 reference; length is an outcome. Enables P1.
3. **SPLASH-DISK-01:** cache on hub disk (S3). 4. **Rule 4:** history sized to the measured window (C2). 5. **PROJECT-DEEP-01:** parallel research workers (R3). 6. **Rule 5 ceiling** after a repetition stop (P2, A4). 7. **Rule 10:** hold and release checked research answers. 8. **Rule 6a:** consented learning store; B1 logs agree/disagree only. 9. (dropped: Splash `/v1/judgments` and the llama-server helpers already score options.) 10. **RT ruling:** Max web budget 12 searches, 40 pages looks picked; check queries carry no household text [R].

Coding (cgh): (1) bench-only sampling override on the coding role (recommended) or a side Splash port; (2) Luna budget (about 120 runs, then 40 a month); (3) may a non-abliterated model ship for coding only; (4) is "Luna plans, local executes" a product option; (5) Claude sanity arm on 10 tasks when API credits return.

## 7. Do not build

Chat model router; inline voting; blind self-refine; tool shortlist at 16 tools [R]; cloud judge on household data; per-type research playbooks; KV quantization; semantic answer cache; formatter pass [R]; Hermes or OpenClaw runtimes.

## 8. Contradictions resolved, unmeasured

Cloud judge: Max local, Codex on Jesse's own 180. Cascade ban: same-model only, now B1. Think gate vs rule 1: rule covers wording only. Persistent cache: on. ChatGPT's auto-switch to Thinking is reported off for Plus and Pro from September 2026 (one secondary source). Unmeasured: 35B effective window and search recall; Splash truncation past 32K; V-eval noise floor; two-stream speed; draft agreement on household prose; the 35B-as-judge shortcut (check once against Max on 60 pairs).

## 9. Token and credit plan

First wave is Claude inline (W1, W3, W4). Pi-lane takes harness, bench and probe work only after W1 to W6, batched. Codex takes Stack changes (W2, W8), pins, side benches and the Luna arm through `wt.sh`. Claude reads one result row per item and asks rule questions through the wizard. Effort (estimate): pi-lane 50%, Codex 40%, Claude 10%. Jesse: 60 votes, section 6.

## 10. Adopt-or-build result

Report: `existing-projects-adopt-or-build-2026-12-02.md` (Opus, vendor-claim speed numbers, nothing run). No single project would have handled all of this, but about five pieces are rebuilt that mature tools already do. Top picks: (1) use Splash's own launch controls (thinking budget, reasoning effort, idle release, memory cap, cache-miss data) and fix the name, keep the clamp, half a day, fixes the field-name bug class (W1 is the first step); (2) Inspect AI (MIT) as the eval runner instead of building one; (3) llama-server router mode for judge, embed, rerank and vision: one child process per model; WATCH; (4) Kapitsa test (claims 351 vs Splash 281 tok/s; we measure 149), one hour, only if D8 shows the engine is the limit and the uncensored Huihui build imports. Keep ours: memory governor and lease, child gates, turn engine, research loop. Avoid LiteLLM (compromised twice in 2026).

## 11. Hand over and retire

Report: `hand-over-and-retire-2026-12-02.md`. Rule: port before delete, parity test first, one release of rollback. Sixteen components reviewed: 1 now (observation), 4 after a test, 2 watch, 1 skip, 8 keep; about 530 net lines retirable, 410 of it dev-only eval code (mostly estimated). Top 8 rows:

| ID | Component | Takes over | Net lines | Verdict |
|---|---|---|---|---|
| R4 | Cache-miss forensics | Splash usage fields (`lost_state`, `reuse_end`) | 0 (avoids new code) | HAND OVER NOW |
| R1 | Thinking-budget translation and clamp | `thinking_token_budget`; keep the ceiling clamp and off-mode default, retire only the `?? 2000` fallbacks | -20 | AFTER TEST, partial |
| R2 | Two sampling records and plumbing | One Stack record to flags or presets | -50 | AFTER TEST |
| R3 | Chat idle release and memory cap | Splash `--idle-release`, `--max-memory` | -50 | AFTER TEST |
| R7 | Judge and raw-arm eval runners | Inspect AI | -410 | AFTER TEST |
| R8 | Hand prompt tuning | GEPA offline | 0 | WATCH |
| R14 | pi-lane warm-up and plumbing | none (`splash pi` only connects an agent to a running port) | 0 | SKIP |
| R5 | Helper-role llama-server supervision | llama-server router mode (one child process per model, a second evictor beside the governor) | 0 | WATCH |
