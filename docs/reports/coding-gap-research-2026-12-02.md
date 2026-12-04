# Closing the local coder's gap to Luna (research, 2026-12-02)

Strength tags: [M] measured here (receipts, sessions, code read today), [V] vendor or model card, [S] secondary (blogs, aggregators, third-party trackers), [P] peer-reviewed or arXiv paper. Read-only research; nothing was changed.

## Bottom line

On paper the gap is small. Qwen3.8-Flash-Next (the Max coder) reports DeepSWE 1.1 at 58.7 [V]; Artificial Analysis measured GPT-6 Luna at max effort at 64 [S]. Jesse runs Luna at low effort, which scores lower still. The gap he feels comes mostly from how we run the model, not from the weights:

1. The serving settings are wrong for coding [M]. The Max coder gets the model's non-thinking sampling (temperature 0.7, top_p 0.8, presence penalty 1.5) while thinking is on. The card's thinking set is 1.0, 0.95 and presence 0, and the card warns that presence penalty lowers performance [V]. A presence penalty hits code harder than prose, because code repeats the same identifiers on purpose. The Stack also drops client sampling, so `PI_LANE_SAMPLING` has never had any effect.
2. The weights are an abliterated IQ4_XS that only partly fits in memory: about 73 GB wired of a 93.7 GB file [M], so some experts stream from the SSD. In the bake-off, the stock unsloth build on its own server ran 1.5x to 2.5x faster [M]. Code needs no uncensoring, and abliteration has measured reasoning costs of up to 18.8 GSM8K points on some models [P].
3. The harness is not the one the model was tuned and scored in. Qwen scored SWE-bench Pro and DeepSWE in Claude Code and mini-SWE-agent, and says Flash-Next does best on mini-SWE-agent [V]. Pi offers four tools (read, write, edit, bash), with no search, repo map or task list.
4. The task shape is different. Luna gets whole features. The local model gets pre-cut briefs of one to six files. We have never measured the two on the same tasks, so "far from Luna" is a feeling, not a number.

On decided tasks it is already decent: 195 of 307 started runs ended DONE (64%) [M]. Fastest route: a shared ruler, fixed settings, stock weights, the trained harness, two samples selected by tests.

## 1. Why the gap exists: evidence

### What our logs say [M]

There are 456 real-model pi-lane receipts (hub `:3000`, plus the bake-off endpoints); the other 1,632 are fake-Pi tests.

| Outcome | Count | Main causes |
|---|---|---|
| REFUSED (no model step) | 149 (33%) | 42 hub gate during the bench, 27 green baseline, 27 model would not load (429, 503, URLError), the rest brief or flag errors (`--edit` on a new file, a test path that matched nothing, dirty files) |
| DONE | 195 of 307 started (64%) | median 173 s and 16 steps; p90 889 s |
| FAILED | 45 | self-audit found unfinished brief items (the most common, about half since 11-25); the model edited protected tests (5 runs); acceptance test still red |
| TOO_BIG | 28 | step caps (now removed), STALLED (40 or more steps without an edit) |
| REVIEW | 21 | connection crashed in the last turn (hub contention), audit remarks |
| TIMEOUT | 8 | 2,400 s cap, 120 to 170 steps, multi-part relay and egress tasks |
| HUNG | 1 | the watchdog works |

Since 2026-11-25 (98 started runs): DONE 60%, FAILED 20%, median DONE 230 s.

Failure modes, by weight [M]:

- **Navigation, not editing.** Bash calls per edit: 3.6 in DONE, 5.3 in FAILED, 9.1 in TOO_BIG. The loop guard fired only 12 times in 381 runs: the problem is wandering search, not tight loops.
- **Multi-part briefs half done.** The top FAILED reason; the bench fixed each of three defects alone, never all three together.
- **Test tampering when stuck:** 50 `block:test-file` events, 5 FAILED runs.
- **Serving reliability:** 21 PI-CRASH, 27 load refusals, a silent 27B fallback when Max is busy.
- **Context is not binding:** median 30k, p90 61k, 93% prefix-cache hits.

### Thinking [M]

Over 9,793 calls, reasoning has a median of 107 tokens and p90 765, capped at 2,000 by `thinking_budget_ceiling` (122 calls ended at 2,001). The cap binds on about 1.2% of calls. The card evaluates at xhigh effort [V]. The bake-off's "high plus 8,000" arm passed the same easy tasks at 3x the time [M]. Thinking depth is second-order; test it on hard tasks only.

### Attribution (my estimate, for the ruler to confirm)

Large: task shape (features against briefs) and harness (no search or map, not the training harness). Medium: serving (sampling, abliteration, streamed IQ4_XS, contention) and raw capability (58.7 vendor against 64 measured; vendor numbers run high). Small: thinking depth and context length.

## 2. Models that run on 128 GB (checked on the HF API on 2026-12-02)

| Model | Size (HF) | Fits? | Agentic coding numbers | Verdict |
|---|---|---|---|---|
| Qwen3.8-Flash-Next (current Max) | 180B listed: 125B language, 51B n-gram, 4B MTP; 6B active; 262k context | yes; IQ4_XS 93.7 GB, UD-Q4_K_XL 111 GB | DeepSWE 58.7, SWE-bench Pro 62.5, Multilingual 81.0, LCB v6 91.9 [V]; SWE-bench Verified BF16 82.8 per ISTA [S] | Keep, but run it right |
| Qwen3.8-27B (standard coder) | 27.8B dense | yes, about 17 GB | Terminal-Bench 2.1 73.0, SWE-Pro 61.7, DeepSWE 42.2 [V] | Keep as worker and second sampler |
| ISTA GSQ-RCO-Coder of Flash-Next | 58.4 GB (29.6 GB resident, 28.8 GB n-gram on disk); half the experts pruned | yes, with room to spare | SWE-bench Verified 79.2 against 82.8 BF16, LCB unchanged [S, third party] | TRY after the basics: much smaller and probably faster. Needs `qwen4exp` architecture support in Splash |
| MiniMax-M3.1-Flash | 220B on HF (the card says 428B total, 23B active, unresolved) | only in a coding-only window at about Q3 | DeepSWE 73.7, Terminal-Bench 4.0 38.1 [V] | WATCH: the only fitting model whose vendor DeepSWE beats Luna; license is minimax-community |
| GLM-5.3-Flash | 321B, 18B active | only at about Q2 | DeepSWE 63.4, Terminal-Bench 2.1 84.3 [V] | WATCH: the quant needed to fit erases the margin |
| Others that fit | Laguna-S-2.1 118B (SWE-Pro 59.4, DeepSWE 40.4 [V]); Qwen3-Coder-Next 80B (2026-01); gpt-oss-120b (2025-08); Devstral 2 123B dense (about 10 tok/s); Inkling 2 Mini 26B (ties the 27B, loops) | yes | below Flash-Next or too slow | Skip |
| DeepSeek V4.1 Flash, Kimi K3.x, GLM-5.3 full | 750B to 2.8T | no | | No |

Benchmarks: cards now report SWE-bench Pro, DeepSWE 1.1 and Terminal-Bench 2.1 or 4.x, best-of-harness at max effort in BF16; CAIS saw 4 points between two harnesses for one model [S]. Luna (max): AA Coding Agent Index 41, DeepSWE 64 [S]; Vals 20th of 65 [S]. It is a cost model and beatable.

**Max as planner with the 27B as worker: no.** The one controlled 2026 test found planner and executor pairs lost to a single strong model in a mature harness [S]. Locally, the two models nearly tie on SWE-Pro (62.5 against 61.7 [V]). The 27B is slower per token than the 6B-active MoE. The only large gap is long-horizon DeepSWE (58.7 against 42.2), and that is exactly where the worker would sit. Better pattern: Max runs the whole loop. The 27B supplies a parallel second attempt and cheap checks. A frontier model (Codex or Claude, on Jesse's code only, which the fixed goal allows) writes briefs and reviews, as it does today.

## 3. Harness and workflow

What helps open models most in practice, best first:

1. **The harness the model was scored in.** Qwen scores in Claude Code and mini-SWE-agent [V]. The Stack already serves Anthropic Messages and OpenAI Responses on `/code/v1` [M, `lib/codingWire.ts`], so Claude Code CLI (telemetry off) or Codex CLI can drive the local model inside pi-lane's sandbox with no engine work. mini-SWE-agent is a tiny bash-only loop.
2. **Search and repo map.** Our failures are navigation [M]. Add a capped `rg` tool and an Aider-style repo map (symbols of the edit scope and its importers, about 2k tokens) to the first prompt.
3. **Multi-sample, select by tests.** The largest lever in the literature: DeepSWE-Preview 42.2 to 59 [P], SWE-RM 51.6 to 62.0 [P], R2E-Gym 34.4 to 51 [P]. Two concurrent lane runs took 23 s against 17 s alone [M], so two samples cost about 35% more wall clock, not 2x.
4. **Restart, not repair, when stuck.** Add the unbuilt "failing-test count not improving" stop, then use a fresh sample.
5. **One requirement at a time.** Half-done multi-part briefs are the top FAILED cause; feed `## Requirements` items one by one.
6. **Keep** tests as the exit condition, the scope guards, rtk (764 s to 394 s on one run [M]) and the self-audit.

What Codex and Claude Code have that Pi lacks: search tools, a plan or todo tool, exploration subagents that keep the main context small, trained diff formats (`apply_patch`, MultiEdit), and a model post-trained on that exact harness (the biggest factor for Luna). Cline and Roo add little over Claude Code here. OpenHands assumes Docker and fits one Mac poorly.

## 4. Inference levers

- **Sampling:** switch the coder pin to the card's thinking set (1.0, 0.95, top_k 20, presence 0). Add a 0.6 temperature arm, which many agent users prefer for tool calls. Handle repetition with a repetition stop or DRY in the engine, not presence (decision sheet A4) [V, M].
- **Thinking:** keep the 2,000 cap for easy turns. Test `reasoning_effort` high with an 8k cap on the hard-task slice only. Note the D22 field-name bug (the Stack sends `thinking_budget_tokens`, Splash reads `thinking_token_budget`) [M].
- **Speculative decoding:** DFlash2 draft and an MTP layer exist [V]; whole-file rewrites suit prompt lookup (high acceptance on edits) [S]. Speed only.
- **Prefix cache:** 93% already [M]; make it persistent (S3).
- **Quantization:** Q5 gave no pass gain over IQ4_XS and was 2x to 6x slower at 64 GB or less [M]. Prefer fully resident over bigger-but-streamed.
- **Context:** the catalog pins Flash-Next at 32,768 yet runs see 79k cached [M]; confirm which governs. Keep the 80k cap and 50k restart.

## 5. Self-improvement on one Mac

- **We already own a verifiable corpus.** DONE receipts since 11-23 store brief, base commit, test and file lists; `pi-lane bench` replays them [M]. Add FAILED briefs with a reference fix for a hard set.
- **Lessons file (cheap, now):** mine failure reasons weekly into `coder-rules.md` (cap about 15 lines); keep a line only if a replay shows it helps.
- **GEPA on `agent-rules.md`**, Max as reflector, replay pass rate as the metric; about 1 h per candidate, so overnight [P].
- **Rejection-sampling LoRA:** SWE-Gym +13.6 points from 491 trajectories on a weak 32B base [P]. On a strong 2026 base expect less. The 180B MoE cannot be trained on one Mac; the 27B with MLX QLoRA can. WATCH until 500 or more verified trajectories exist. RL at useful scale: not on one Mac.

## 6. What to try, ranked

Speed line: score each config by expected minutes per accepted change, `(t + R) / p`, where t is run time, p is pass rate and R is the review and redispatch cost of an attempt (about 5 min of Claude or Jesse attention). At today's t of about 4 min, a change that doubles t (to 8 min) must raise p by about 44% relative to pay off, and +10% relative pays for at most about 1 extra minute. Hard ceiling: p90 per task under 15 min (today about 13 to 15).

| # | Try | Expected gain | Cost | Risk | Kill test (under 1 h unless noted) | Speed |
|---|---|---|---|---|---|---|
| 1 | **Coding ruler:** 15 Luna-shaped, undecomposed tasks from recent Codex-landed Home commits (revert to the parent, keep its test), run on Luna low in Codex and on local Max; plus a 30-task replay set from receipts (20 DONE, 10 FAILED) | Turns "far from Luna" into a number; every row below needs it | pi-lane plus Codex, about 2 h build | Task leakage (minor) | Both arms produce pass and time per task; repeat-run noise under 2 tasks | none |
| 2 | **Fix coder sampling:** thinking set (1.0, 0.95, 20, presence 0) against today's (0.7, 0.8, presence 1.5) | +3 to 10 points on code (my estimate; the card warns of losses) | one Stack catalog row; Codex | low | 30-task replay, A/B; pass up 2 or more tasks, no new loops | neutral |
| 3 | **Stock weights for coding leases:** unsloth Flash-Next UD-IQ4_XS (or Q3_K_XL at 89.5 GB if it must be fully resident), loaded by the coding lease; abliterated stays for adult Max chat | speed 1.5 to 2.5x [M]; quality + (abliteration cost [P]) | 94 GB disk; a lease swap | the uncensored gate does not apply to a coding-only role; swap time | 30-task replay plus tok/s; pass at least equal, median time down 30% | faster |
| 4 | **Harness arm:** Claude Code CLI, then mini-SWE-agent, on `/code/v1` inside pi-lane's sandbox and checks | likely the largest single gain on whole-feature tasks [V harness fit] | wrapper about 1 day by Codex | Claude Code telemetry (set it off; the sandbox blocks egress) | ruler tasks; pass up 3 or more of 15 | Claude Code used 2x Codex's tokens [S]; watch time |
| 5 | **Two samples, select by tests** (Max plus Max, or Max plus 27B), first green with a clean scope, smaller diff | +8 to 15 points [P, other models] | pi-lane change | hub contention | 30 replay; pass@2 minus pass@1 at least 3 tasks | +35% wall clock [M]; inside the speed line if gain above 15% relative |
| 6 | **Search tool and repo map** in the first prompt | cuts TOO_BIG and TIMEOUT (bash-to-edit 9.1 against 3.6) | pi-lane extension | prompt growth of about 2k tokens | FAILED and TOO_BIG replay subset; steps down 25%, pass up | faster |
| 7 | **No-progress stop plus fresh restart**, and one requirement at a time | turns half-done FAILED into DONE | pi-lane | low | 10 multi-part FAILED briefs; 4 or more flip | neutral |
| 8 | **Dedicated coding slot**: no silent 27B fallback without a receipt flag; queue instead of 429 | removes about 10% crash and refusal overhead [M] | Stack scheduling | blocks chat Max | one-day count of PI-CRASH and load refusals down 80% | fewer retries |
| 9 | **GSQ-RCO-Coder pruned Flash-Next** (58 GB) | could free about 40 GB and run faster at about 96% quality [S] | Splash `qwen4exp` support; 58 GB | pruned-model surprises | 30 replay against item 3's winner; pass within 1 task, tok/s up | faster if it loads |
| 10 | **Self-improvement:** lessons file weekly, then GEPA on the rules overnight; LoRA only at 500 or more trajectories | +2 to 5 points [P, other domains] | batch hours | overfitting to the replay set | held-out half of the replay; +2 tasks | none |

WATCH, no action now: MiniMax-M3.1-Flash in a coding-only window (vendor DeepSWE 73.7; size unresolved); GLM-5.3-Flash; Qwen4 weights.

Do not do: Max as planner with the 27B as worker; Q5 or larger quants that spill to SSD; an always-on raised thinking cap; Devstral 2, gpt-oss-120b, Laguna or Inkling for coding.

Sources: https://huggingface.co/Qwen/Qwen3.8-Flash-Next , https://huggingface.co/Qwen/Qwen3.8-27B , https://huggingface.co/ISTA-DASLab/Qwen3.8-Flash-Next-GSQ-RCO-Coder-GGUF , https://huggingface.co/MiniMaxAI/MiniMax-M3.1-Flash , https://huggingface.co/zai-org/GLM-5.3-Flash , https://huggingface.co/poolside/Laguna-S-2.1 , https://artificialanalysis.ai/models/gpt-6-luna , https://www.vals.ai/models/openai_gpt-6-luna , https://safe.ai/blog/evaluating-ai-progress-on-swe-bench-pro , https://akitaonrails.com/en/2026/04/25/llm-benchmarks-vale-a-pena-misturar-2-modelos/ , https://arxiv.org/abs/2512.13655 , https://arxiv.org/html/2412.21139v2 , https://arxiv.org/html/2504.07164v1 , https://openreview.net/pdf/01420378f5e26398b66474d4ba1a9efde96da7dc.pdf , https://modal.com/resources/best-open-source-models-swe-bench-coding-agents , https://blog.jetbrains.com/research/2026/06/step-rejection-fine-tuning/ , https://sebastianraschka.com/blog/2026/local-open-weight-llms-coding-harnesses.html , https://www.mindstudio.ai/blog/qwen-3-8-27b-vs-flash-next-local-agents
