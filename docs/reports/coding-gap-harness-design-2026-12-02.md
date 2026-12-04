# Coding gap harness: design (2026-12-02)

Read-only design, parallel to the ChatGPT gap harness. Counts come from scripts in `scratchpad/s/` (no text copied out).

## Bottom line

- **The arm under test is not what we call it.** `maipai-coder-max` is the coding Max tier, which `follows: {max: "chat"}` (Stack `featureRows.json`), so pi-lane has run on the Huihui abliterated Qwen3.8 Flash Next 177B at UD-IQ4_XS, thinking off, launched at a pinned 32K window, with the chat pin temperature 0.7, top_p 0.8, presence penalty 1.5. The 27B (`qwen3.8-27b-ud-q4-k-m`, temperature 1.0, presence 0) is coding Standard and has 8 receipts.
- **Two earlier A/Bs measured nothing.** The Stack coding wire drops every client sampling field (`codingWire.ts` `DROPPED_CLIENT_SAMPLING`), so the 31 `--sampling` runs ran the pin. The thinking budget goes out as `thinking_budget_tokens`, which Splash ignores (decision sheet F3), and Max runs with thinking off, so the 41 `--thinking` runs and the bakeoff's "thinking high + 8000" row are not evidence.
- **A context cliff at 32K.** For Max runs that started, DONE is 74% under 16K tokens, 79% at 16 to 32K, 44% at 32 to 48K, 33% at 48 to 64K, 36% above 64K. Pi believes the window is 100,000 (`cfg/models.json`), the engine was launched at 32,768. Either Splash shifts context silently or harder tasks run longer; one probe decides (FF-2).
- **Corpus is plentiful.** 5,307 test-carrying commits of 1 to 6 source files in five repos, 55 replayable pi-lane tasks, a ready 12-task StackChan set. The ChatGPT export adds little: 577 fair coding turns, 126 with a 2025-or-later reference, about 24 executable.
- **Likely gap shape** (to measure): pi-lane passes 66% of Claude-written, file-listed briefs on the first started run; Luna gets vaguer asks. Vary the brief, or the harness measures Claude's briefs.

## 1. Task corpus

### (a) Our own (primary; private, after every model's cutoff, so no contamination)

Mined from `origin/main`: a commit qualifies when it changes a test file, 1 to 6 non-test source files, and 3 to 400 source lines.

| Repo | Commits | Candidates | 1 file | 2 to 3 | 4 to 6 | Stack |
|---|---:|---:|---:|---:|---:|---|
| home | 9,495 | 2,850 | 788 | 1,227 | 835 | TS (2,693), 726 since 10-15 touch frontend |
| stack | 1,399 | 620 | 187 | 251 | 182 | TS, backend only |
| stackchan | 2,477 | 790 | 230 | 335 | 225 | Python (686) |
| commons | 1,803 | 775 | 280 | 323 | 172 | TS and Python |
| bot | 575 | 272 | 73 | 118 | 81 | Python |

Not verified: how many fail at the parent; SWE-style mining usually keeps half or less, so expect roughly 1,500 to 2,500 valid tasks. Environments: since 2026-10-15 Home candidates sit on 479 distinct lockfiles (pin bumps), Stack on 52 (top five cover 347 of 540). Start with Stack and StackChan.

Recovery: `git archive <parent>` into a fresh folder (never `data-scratch` or `.env`), overlay the commit's test files, install with network in this prep step only, keep the task when tests fail at the parent and pass with the commit. Store `task.json` (parent, commit, visible and hidden test commands, edit list, reference diff stat). Run gitleaks and the PII wordlist over the tree before a Codex arm sees it.

pi-lane receipts: 2,088, of which 438 real model runs since 2026-11-23. 205 distinct briefs store `args` and `base_commit`; of the DONE ones, 55 resolve in Home or Stack (5 Stack commits are gone) and 62 ran in StackChan or bot worktrees, unchecked. Their briefs are Claude-written and file-listed, so they are the precise-brief tier, not the headline. Existing set: `bench/swe/tasks.json`, 12 StackChan tasks (4 easy, 4 medium, 4 hard).

### (b) Public (secondary; calibration against published numbers only)

- SWE-bench Verified or Lite: x86 Docker images per repo, part of the set fails on arm64, images must be pulled ahead; 2015 to 2023 repos, heavily contaminated. A 20-task slice only, to place both arms on a public scale. Fresh monthly sets (SWE-rebench style) have the same Docker cost and low contamination.
- Aider polyglot (225 Exercism tasks, 6 languages): runs natively with local toolchains; contaminated (public solutions). 30 tasks as an edit-format floor.
- LiveCodeBench (date-windowed, pure Python grader) and Terminal-Bench (Docker, fetches packages): not our work type or not offline; skip in v1.

Not checked today: current image arch support and dataset versions.

### (c) ChatGPT export (side stratum, not the coding headline)

Strict recount (same fair rules as the chat harness, GPT-3.5 and 4o-mini excluded): 2,818 coding turns, 577 fair. The 7.3k figure is the coding count before the fair filter; the chat harness's looser label gives 2,958. Of the 577: 402 write from a spec, 104 explain, 44 fix pasted code, 27 debug a pasted error; 451 have a GPT-4o reference, 126 a GPT-5-or-later one. Executable: about 24 stdlib-only Python and 42 import-free JS or TS answers; the rest (152 shell) go to the blind pairwise judge. The chat harness's 40-prompt coding stratum already covers this. Add a 30-turn side stratum only if the complaint covers chat answers about code; run executable answers against tests a local model writes from the prompt.

## 2. Arms

| Arm | What | Why |
|---|---|---|
| L-max | pi-lane as is: Flash Next 177B, chat pin sampling, thinking off | today's baseline |
| L-std | pi-lane on `maipai-coder` (27B, temperature 1.0, presence 0) | cheaper, no household eviction; may beat L-max because of sampling |
| L-max-fix | L-max with presence 0, compaction at the real window | tests FF-2 and FF-3 |
| L-plan | Max writes a plan (files, steps, test to watch) from a T2 brief; a fresh worker session executes it | decomposition remedy |
| L-cx | Codex CLI as the harness, pointed at the local `/code/v1` (`/v1/responses` is served) | separates harness from model; uses no Codex plan |
| X-luna | Codex Luna, low effort | reference |
| X-plan+L | Luna writes the plan only, local executes | diagnostic: is the gap planning or execution |
| C-ref | Claude, 10 tasks via `api-worker` when API credits exist | sanity ceiling only |

Optional later: stock (not abliterated) Flash Next UD-Q4_K_XL on a side Splash port (bakeoff: 1.5x to 2.5x faster).

Running Codex: hook `block-direct-codex.sh` allows Codex only through `scripts/wt.sh`, and `wt.sh run codex` (`codex exec -s workspace-write`) works only in a `wt.sh` worktree. Add one flag, `wt.sh run codex --task-dir <bench folder> --json-log <file>`, with `MAIPAI_CODEX_BIN=codex-luna-low` (wrapper exists); `wt.sh` is a risky surface, so full gate. Not `codex-worker`: it runs `danger-full-access`, network on, unfair against offline arms. Plan use: Luna runs each frozen and held-out task once, never in kill tests; log tokens from `--json`, stop at a monthly cap.

Isolation: one folder per task and arm (APFS `cp -c` clone of the prepared tree, fresh git repo for the diff), pi-lane's sandbox (loopback only), Codex with network off, wall cap 2,400 s, idle 300 s. Arms never see hidden tests. One Max window per batch, `liveHubQuiet` checks, pi-lane's 2-slot lock.

## 3. Metrics (one JSONL row per task and arm)

- Visible pass, hidden pass (module suite, no new failures), first-try pass, rounds to pass.
- Wall time, Max-minutes (household cost), prompt, cached and completion tokens (today `tokens` mixes them: median 159K, p90 3.4M).
- Tool calls by type, loop blocks, stall stops, context peak, restarts.
- Diff against the reference (files, lines, files outside the set, test added), judged scope creep and style match (local judge; Codex on 20 to calibrate).
- Verdict mix. REFUSED and BLOCKED are infrastructure, scored apart (today 25% of runs: 27 green at baseline, 28 model never loaded, 14 dirty files).
- Quality per minute: hidden passes per engine-hour and per Max-hour.

Speed budget (proposal): adopt a change for +5 points of hidden pass at up to 1.25x median wall time, +10 at 1.5x, +20 at 2x; over 2x only when it converts a whole failure class. Faster with no loss: adopt. Always show local wall time against Luna's on the same tasks.

## 4. Sample design

Power (paired, McNemar, alpha 0.05, power 0.8): a 30-point gap (Luna 80%, local 50%) needs about 32 tasks; a 25-point gap about 55; a 15-point improvement about 85; a 10-point improvement about 155. Throughput: pi-lane median run 183 s, p90 926 s, two slots, so about 15 to 25 tasks per hour per local arm.

- **Frozen v1, 60 tasks:** Stack 24, Home 24 (8 frontend), StackChan 12. Size 20 one-file, 25 two-to-three, 15 four-to-six; half fixes, half features. Two briefs each: T1 precise (files, test, steps, as Claude writes them) and T2 issue-style (Max rewrites the commit subject plus failing test output; a leak check rejects identifiers found only in the reference diff's added lines). T3 one-sentence on 10 tasks.
- **Held-out, 40 tasks:** newest commits after the freeze, refreshed monthly; only to confirm a GO.
- **Gap run:** 60 tasks times T1 and T2 for L-max, L-std, X-luna. Run L-max twice for the same-arm flip rate; a smaller effect is noise.
- **Kill test (one hour per arm):** the candidate runs only on the baseline's failed tasks (about 20 to 25) plus 15 passed ones as a regression guard. GO to the full 60 at 6 or more fixes with at most 1 regression (sign test p under 0.05); KILL at 2 or fewer; otherwise run the held-out 40.

Recipes, one variable each: sampling (presence 1.5 to 0, then temperature 0.7 against 1.0; needs FF-3); thinking (off, 2K, 8K as `thinking_token_budget`); harness (Pi against Codex CLI on the same model); planner (L-plan, X-plan+L on T2); verify loop (repairs 2 against 4, plus a no-progress stop); context (compaction at 24K against 100K, on the 32K-plus tasks first).

## 5. Failure taxonomy and remedies

A local judge tags each non-pass from the log, diff and test output.

| Tag (signal) | First remedy | If that fails |
|---|---|---|
| wrong_file (many reads, no edit, stall stop) | repo map in the first prompt | planner split |
| partial (audit PARTIAL, some tests red) | decompose into one-behavior steps | planner split |
| edit_format (`nearest` events, edit thrash) | whole-file rewrites for small files | harness swap (L-cx) |
| loop (loop blocks, identical calls) | stuck check with forced replan | sampler change |
| context_loss (DONE falls with context) | real window, earlier compaction | model swap |
| wrong_logic (visible green, hidden red) | verify-fix loop on the module suite | thinking budget, bigger model |
| overreach (diff 3x reference) | scope check in the audit | lower temperature |
| api_misuse (type errors on library calls) | inject the signatures used | model swap |
| slow_but_right (over 2x Luna time) | draft model, quant, prompt cache | Standard tier |

## 6. Issues found in the current lane

FIX-FIRST (they invalidate a measurement):
1. FF-1 Arm identity: receipts record only `maipai-coder-max`. Record resolved model id, engine, window and sampling per run; fix the "27B" label.
2. FF-2 Window: Pi is told 100,000, Max launches at 32,768, yet runs past 32K finished. Probe whether Splash truncates or shifts; set Pi's window to the real one minus the reply cap.
3. FF-3 Sampling and thinking cannot be varied: the coding wire drops client sampling, the budget field name is wrong (F3), Max thinking is off. Add a bench-only override (an allowlisted key may pass sampling and `thinking_token_budget`) or a side Splash port. Otherwise every such A/B repeats the baseline.
4. FF-4 Codex arm path: `wt.sh run codex --task-dir`, JSON log, network off.
5. FF-5 `bench/swe/make_tree.sh` links a venv in the removed `kind-wozniak` worktree. `pi-lane bench` was tested only with the fake Pi: smoke it on 3 real tasks.
6. FF-6 Infrastructure noise: 28 of 438 runs never loaded the model (429 or 503); the slot lock covers only pi-lane. Check the hub is quiet per batch; score REFUSED and BLOCKED apart.

FIX-AFTER: the unbuilt thrash stop ("failing-test count not improving"); split the `tokens` field; `docs/dev/pi-lane.md` names neither model nor window; the Flash Next sampling pin admits "the Flash Next card was not checked" (presence 1.5 on code is a likely harm, kill test 1). For the chat harness: `GET /stack/v1/modes` confirms feature ids `chat` and `coding` (coding levels `standard`, `max`).

LEAVE: memory notes on coding mode (Ornith 122B, retired 2026-11-21), the old OpenCode lane log (35 dispatches), `pi-lane queue` warm-up.

## 7. Phased plan

| Phase | Work | Runner | Effort |
|---|---|---|---|
| 0 | FF-1 to FF-6: receipt fields, window probe, bench override or side port, `wt.sh` flag, venv fix, 3-task bench smoke | pi-lane for code with tests; Codex for the `wt.sh` change; Claude reads the window probe | 0.5 to 1 day |
| 1 | Miner and validator (red at parent, green at commit), T2 brief writer with leak check, frozen 60 and held-out 40 | pi-lane builds; the miner runs unattended | 1 day plus about 4 engine hours of validation |
| 2 | Gap run: L-max (twice), L-std, X-luna on T1 and T2 | pi-lane runner; Codex via `wt.sh` | about 12 engine hours, 120 Luna runs |
| 3 | Judge tags, diff quality, report page (`RESULTS.md`, private task ids only) | pi-lane; Codex judge on 20 | 0.5 day |
| 4 | Kill tests in order: presence 0, compaction, repo map, planner split, thinking budget, harness swap, verify loop | pi-lane | 1 hour per arm |
| 5 | Public slice (Aider polyglot 30, SWE-bench 20) for outside calibration | Codex builds, pi-lane runs | 0.5 day |

Claude reads one summary row per arm and ten failure samples a week.

Open questions for Jesse:
1. Bench-only sampling and thinking override on the Stack coding role (recommended), or a side Splash port that needs a Max-sized memory window of its own.
2. Monthly Luna budget for the reference arm: about 120 runs for phase 2, then 40 per month (recommended cap).
3. Whether a non-abliterated coding model may be tested and shipped for coding only, given the uncensored gate in the decision sheet.
4. Whether "Luna plans, local executes" is a product option (planning text holds repo code only, no household data) or a diagnostic.
5. Claude sanity arm on 10 tasks: yes when API credits return, or skip.

Not verified: the share of mined commits that are red at the parent, Codex Luna wall time and token use per task, whether Splash truncates past 32K, and which sampling pin applies when coding follows chat Max.
