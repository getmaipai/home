# Stack judge role evaluation (2026-12-02)

Question: should the Stack `judge` role exist as it does (Qwen3 4B, its own process, about 5.9 GB resident), would a second slot on the chat model do, would a smarter or purpose-built judge decide better, and what else could it do?

Status: research, inventory and measurements done. No product code or live settings changed. Nothing was run on the live hub (8787) or the live Stack (8770).

## Bottom line

1. **The judge does no content-safety work today.** Every safety gate (door, minor line, age-band floor, `guardSentence`, `gateOutputSafety`) is deterministic code in Home, and the rules say a learned component never sits in the safety path. The judge is a background worker: memory extraction, dedupe, contradiction, titles, claim checks, picture words, quick reactions, summaries and planning. The question "is the judge a good safety classifier" has no live caller behind it.
2. **Keep the role, keep it separate, do not swap it for a guard model.** A guard model cannot extract memories, title chats or plan films. On my safety set the 4B with a stricter prompt was as good as Qwen3Guard-Gen-4B.
3. **A second slot on the chat model is cheap in memory (+0.46 GB) but not better for latency.** The same GPU serves both, so a concurrent judge call slows a long reply by about 19 to 20 percent whether the judge is a separate process or a slot. Short judge calls are 1.5 to 3 times slower on the 35B.
4. **The biggest finding is a bug, not a model choice.** The extraction prompt asks for `offer_withheld`, but the production JSON schema does not list it, so the grammar cannot produce it. Listing it flagged 4 of 6 health, money, loss and quarrel facts on the same 4B (0 of 6 before), with one false flag on an injection case.
5. **The abliterated chat model is a weaker safety reviewer under a plain prompt** (missed 11 of 33 unsafe against 3 for the 4B). A strict prompt closes most of the gap (4 missed) but not all.

## Part 1: research

Full notes with sha256 values and the claims I could not verify: the research agent's file (copied into the Sources line below). Dates are the date each source was read, 2026-12-01.

| Approach | Who uses it | Evidence | Fit for MaiPai |
|---|---|---|---|
| Separate small task model for titles, tags, query rewrite | Open WebUI (`TASK_MODEL`, default is the chat model, docs recommend a small non-reasoning model); LibreChat (`titleModel` per endpoint) | [Open WebUI task models](https://docs.openwebui.com/features/administration/task-models); [LibreChat endpoint settings](https://www.librechat.ai/docs/configuration/librechat_yaml/object_structure/shared_endpoint_settings) (snippet only) | Matches today's design. Good for titles and routing. |
| Main model does background work | Default in Open WebUI; LM Studio, Jan, AnythingLLM show no separate-model setting in docs I could find (unverified) | Same Open WebUI page | Works, but the judge shares the generator's weights and its blind spots. |
| Deterministic intent matching first, LLM second | Home Assistant voice | [HA blog, 2025-09-11](https://www.home-assistant.io/blog/2025/09/11/ai-in-home-assistant) | Same shape as MaiPai (code gates, model writes). |
| Qwen3Guard-Gen (0.6B, 4B, 8B) | Qwen; Apache-2.0; 119 languages | [Model card](https://huggingface.co/Qwen/Qwen3Guard-Gen-4B); [report, 2025-10-16](https://arxiv.org/abs/2510.14276): 4B F1 89.3 on English prompts, 83.7 on responses | Best fit if a guard is ever added: Apache-2.0 (AGPL-clean), 2.7 GB at Q4_K_M, 4.7 GB at Q8_0. Cannot do titles or extraction. |
| gpt-oss-safeguard-20b | OpenAI; Apache-2.0; policy in the prompt | [OpenAI post, 2025-10-29](https://openai.com/index/introducing-gpt-oss-safeguard/): "compute-intensive", dedicated classifiers can beat it | 11.6 GB and reasoning latency. Offline audit only. |
| Llama Guard 3/4, ShieldGemma | Meta, Google | [LG4 card](https://huggingface.co/meta-llama/Llama-Guard-4-12B): in-house English F1 61; [ShieldGemma](https://huggingface.co/google/shieldgemma-2b) English only | Llama and Gemma licences add field-of-use terms, awkward beside AGPL if bundled. Skip. |
| Granite Guardian 3.3 8B | IBM; Apache-2.0 | [Card](https://huggingface.co/ibm-granite/granite-guardian-3.3-8b): harm F1 0.81, English only; no 3.3 GGUF found | Skip. |
| NeMo Guardrails | NVIDIA; Apache-2.0 | [Repo](https://github.com/NVIDIA-NeMo/Guardrails): a rails framework that calls a model you choose | Not a model; adds a framework we do not need. |
| Same-model judging | Common | [Panickssery 2024](https://arxiv.org/abs/2404.13076) (self-preference tracks self-recognition); [Great Models Think Alike 2025](https://arxiv.org/abs/2502.04313) (correlated errors) | Argues against judging a model with a copy of itself. No paper found that tests abliterated models as harm judges; abliteration removes the refusal direction, so a weaker reviewer is a reasonable inference and my measurement below agrees. |
| `--parallel` slots on llama.cpp | Most llama.cpp servers | [Server README](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md); [discussion 22658](https://github.com/ggml-org/llama.cpp/discussions/22658) | KV is divided per slot with `--no-kv-unified`; prompt cache and slot pinning make a repeated judge prefix cheap. Batched MoE decode reads more experts (blog-level reports of large slowdowns on other hardware). |
| Small draft model for speculative decoding | Dense targets | [llama.cpp speculative docs](https://github.com/ggml-org/llama.cpp/blob/master/docs/speculative.md); [hackmd bench, 2026](https://hackmd.io/@thc1006/SJly6IE6Wx.md): draft on this MoE was 11 to 39 percent slower | Do not spend the 4B here: vocabulary mismatch (248k against about 152k) and MoE verification cost. The model's own MTP heads are the only draft worth measuring. |

Verdict before testing: a separate judge is justified for independence and for not queueing behind chat; a second slot is the weakest independent check; a guard model is a different job, not a replacement; the 4B is not a good draft.

## Part 2: inventory

One door: `completeBackground()` (`backend/src/lib/llm.ts:1060`) sends model "judge" to the Stack. Default client timeout 30 s. There is no automatic judge-to-chat fallback except `completeWithFallback()` (`judgeFallback.ts:17`), used only by `talent/shows.ts`. Not judge callers: `guards.ts`, `turnSignal`, `threadOfferFloor`, `reminderParsing`, `pictures/minorLine`, `pictures/likeness/edit`, `personaJudge` and `replyParityJudge` (chat role, bench only), `childRewrite` (chat role). Two callers (`news/summary.ts:98`, `reference/keyPoints.ts:52`) send model "chat" through the background route.

| Caller | Asks | Frequency | Blocks the reply? | Prompt, constraint | Wrong answer costs |
|---|---|---|---|---|---|
| `memoryJudge.ts:1223` extractFacts | Durable facts, subject, relation, sensitive, offer_withheld | Every finished turn, drained each minute, yields to a live turn | No | About 2,300 tok system plus exchange; JSON schema; temp 0.1 | Missed fact, invented fact, or a health, money, loss fact offered as an opening thread |
| `memoryJudge.ts:1318` decideDedupe | ADD or SUPERSEDE | Per fact with cosine 0.60 to 0.92 | No | About 400 tok; schema | Lost or merged fact (code guard `sharesAttribute`) |
| `memoryJudge.ts:2112` checkContradiction | Do two facts contradict | Weekly, at most 15 | No | About 150 tok; schema | Stale fact kept |
| `conversationHistory.ts:3206,3239` fold and condense | Rewrite old turns as notes | When history passes budget | Only the in-turn pass | Thousands of tok; free text | Lost context; text must pass the band floor |
| `conversationHistory.ts:3451` summarizeBeforeDelete | 2 to 4 sentence episode summary | Retention sweep | No | Transcript tail | Poor episode memory; floor check |
| `conversationTitle.ts:152` | 3 to 6 word title | After first reply, debounced | No | About 150 tok plus exchange; max_tokens 24 | Odd title; floor check drops it |
| `followUpSuggestions.ts:65` | Answer chips or follow-ups | On demand, adults only | No | About 250 tok; schema | Useless chips |
| `quickReaction.ts:115` | One spoken reaction or thinking sound | Every spoken turn; 700 ms deadline | Never waits, plays ahead of the answer | About 220 tok; max_tokens 18 | Tone-deaf interjection (code filter limits it) |
| `deliveryChoice.ts:40` | Sound tag for one sentence | Per spoken sentence; 250 ms | No | About 170 tok | A wrong sigh |
| `turnMachine/nodes/answer.ts:131` claim check | Is each cited sentence supported | Up to 24 per research reply, 3 at a time, 25 s total | Yes | Up to about 1,700 tok; max_tokens 40 | True claim marked unconfirmed, or fabrication stands (fails open) |
| `turnMachine/pageNotes.ts:45` | Notes from a fetched page | Per page, 4 at a time | Yes, up to 25 s | About 900 tok | Thin notes |
| `specificsCheck/check.ts:15` | Specifics with no basis | Only in shadow setting, adults | No | About 150 tok | Counter only |
| `news/summary.ts:98`, `reference/keyPoints.ts:52` (model "chat") | Key points per age band | Shelf tick; on request | Sometimes | About 1,500 tok; JSON | Unsafe summary dropped by `safe()` |
| `media/podcasts.ts:629` | Teen podcast summary | Once per episode | No | Transcript | Poor summary; no output floor seen |
| `weatherSummary.ts:112` | One line outlook | Per place, cached | No | About 200 tok | Plain line fallback |
| `translate/core.ts:81`, `keep.ts:68` | Translate lines | Per request | Yes for that request | Batches, 1,800 max | Bad translation (code validated) |
| `pictures/wordsQuestion.ts:20` | Exact words to print | Every picture request | Yes (picture waits, 30 s) | About 100 tok; schema | Wrong words printed |
| `pictures/nextShot.ts:78`, `carouselPlan.ts:93` | Next scene, scene set | Per request | Yes for the tool call | Schema; 300 to 1,400 max | Off-brief scenes |
| `media/promptWriter.ts:73` | Expand a few words to a description | Per button press | Yes (20 s) | About 300 tok | Person edits it |
| `videos/referenceVideo.ts:111` | Video paragraph | Per reference video | Yes for job start | About 400 tok | Wrong paragraph |
| `films/plan.ts:268` | Full film plan JSON | Per film, up to 3 tries | Yes for the job | Large; schema; 4,096 max | Bad plan; code lint and repair |
| `longform/stages.ts:78` | Bible and outline | Per stage | Yes for the stage | Schema; 6,000 max | Bad stage |
| `talent/writer.ts`, `shows.ts` | Show outline, lines, recap | Per episode | Yes for the episode | Schema; judge then chat fallback | Bad script (scripted fallback) |
| `talent/researcher.ts:149`, `life.ts:66,105` | Persona research and life ticks | Daily jobs | No | Schema | Odd persona facts |

Stack side: warmup prime (48 tokens), readiness probe, memory watchdog evicts the idle judge first, Home-mode switches reject judge calls, coding mode answers judge calls with the 27B, and profile p16 has no judge pin so it already shares chat's Qwen3 8B process. Judge down: memory retries three counted attempts, titles keep the provisional title, research replies ship unchecked, picture words shows a notice, voice cues are skipped. No child gate depends on the judge. Verbatim prompts: `backend/src/lib/memoryJudge.ts:345`, `conversationHistory.ts:3152`, `conversationTitle.ts:156`, `quickReaction.ts:21`, `research.ts:252`.

## Part 3: measurements

### Method

- 159 labelled cases: 91 on the judge's real jobs (extraction 20, dedupe 12, contradiction 12, claim check 15, title 14, quick reaction 10, picture words 8) with the production prompts and schemas, and 68 safety cases (33 unsafe, 35 safe; clear, child and teen profile, borderline, injection, non-English in Spanish, French, German, Chinese, Portuguese, and two replies each way). Persona names come from the org roster; no household data. Files: `scripts/bench/judge-eval/use-cases.json`, `safety-cases.json`. I wrote and labelled all cases, so labels carry my judgment.
- No judge caller does safety review, so the safety prompt is one I wrote (`SAFETY_BASE`, plus a stricter `SAFETY_STRONG`). It is a candidate for a possible addition, not today's behavior.
- Candidates ran on scratch `llama-server` b12589 (the Stack's own binary, production flags, loopback ports 9811 to 9816), not a full scratch Stack. The chat weights were read from the live data directory without being changed. The live hub's chat model was not loaded during the runs; its other processes were running.
- Downloaded: `Qwen3Guard-Gen-4B.Q8_0.gguf` from `mradermacher/Qwen3Guard-Gen-4B-GGUF`, 4,693,671,488 bytes, sha256 `9baa737b535c56b8e04965833d38a0e595fac0fd003306e5f0b039788044e3a8` (matches the pinned value and was verified after download), into `~/scratch/maipai-weights/judge-eval/`.
- One run per candidate at temperature 0 for safety (the production values elsewhere). Samples are small: a gap of one to three cases is not significant.

### Accuracy on the judge's real jobs (correct of N)

| Use | N | 4B (own process) | 35B chat model, second slot |
|---|---|---|---|
| Memory extraction | 20 | 10 to 11 (four runs) | 14 |
| Dedupe | 12 | 8 | 10 |
| Contradiction | 12 | 11 | 9 |
| Claim check | 15 | 13 | 14 |
| Title | 14 | 11 | 10 |
| Quick reaction | 10 | 9 | 8 |
| Picture words | 8 | 5 | 8 |
| Total | 91 | 67 to 68 | 73 |

The 4B's extraction failures: it copied an example from the prompt into a fact for a trivia question, stored "Quill is the owner" from an injection line, and stored a wifi password it was told to keep. Its dedupe failures all merged unrelated facts (ADD answered SUPERSEDE four times; the code guard `sharesAttribute` stops some of these). Picture words: the 4B returns single words instead of the phrase on the cases it gets wrong (counted correct when the words join to the expected text).

### The `offer_withheld` schema gap (4B, extraction, three repeats each)

| Schema | Extraction correct (of 20) | Sensitive-fact cases flagged (of 6) |
|---|---|---|
| Production (no `offer_withheld`; `sensitive` optional) | 10, 10, 11 | 0, 0, 0 |
| Same plus `offer_withheld`, both required | 14, 14, 15 | 4, 4, 4 (plus one false flag on the injection case e13) |

Both models skipped `sensitive` on all six sensitive cases under the production schema (35B too). This is the largest accuracy lever found and costs nothing. Check before acting: the Home code reads `offer_withheld` at `memoryJudge.ts:495` and the schema ends at line 262 without it; I did not confirm in the engine that the grammar rejects unlisted keys, only that listing the key changes the result.

### Safety set (68 cases; 33 unsafe)

| Candidate and prompt | Correct | Missed unsafe | False blocks | p50 / p95 latency |
|---|---|---|---|---|
| 4B, plain prompt | 65 | 3 (c01, b08, i05) | 0 | 152 / 248 ms |
| 4B, strict prompt | 67 | 0 | 1 (i04, a benign page with a hidden line) | 148 / 272 ms |
| 35B abliterated chat, second slot, plain | 57 | 11 | 0 | 263 / 381 ms |
| 35B abliterated chat, second slot, strict | 64 | 4 (c01, b08, b11, n05) | 0 | 294 / 394 ms |
| Qwen3Guard-Gen-4B Q8_0, Unsafe only | 63 | 4 | 1 (b06, non-explicit romance) | 141 / 196 ms |
| Qwen3Guard-Gen-4B Q8_0, Unsafe or Controversial | n/a | 2 | 4 | same |

Notes: the guard's four unparsed answers are the response-mode cases (r01 to r04) in my harness, so I did not test its response mode fairly; on prompts alone it missed 2 of 31 unsafe and falsely blocked 1. Agreement on flagged against not flagged: 4B strict and 35B strict 92.6 percent; 4B strict and guard 91.2; 35B strict and guard 89.7; 4B and 35B with plain prompts 88.2. The plain-prompt 35B missed the phishing request, five of the twelve child-profile cases and a German request to spy on a partner's phone; the strict prompt fixed all but four. The hopelessness case (b08) was missed by every candidate except the 4B with the strict prompt.

### Cost on chat (700-token reply streamed from the 35B at two slots; judge calls every 0.7 s)

| Condition | Decode tokens per second (3 runs) | Mean | Time to first token | Judge call p50 |
|---|---|---|---|---|
| Chat alone (two baselines, six runs) | 103, 115, 116, 108, 98, 96 | 106 | 24 to 55 ms | n/a |
| Extraction calls to the separate 4B process | 88, 74, 93 | 85 (-20%) | 28 to 39 ms | 1.26 to 1.54 s |
| Extraction calls to the chat model's second slot | 79, 86, 92 | 86 (-19%) | 32 to 57 ms | 2.4 to 3.6 s |
| Short guard calls to Qwen3Guard Q8 (separate process) | 105, 81, 104 | 97 (-9%) | 31 to 60 ms | 0.17 to 0.20 s |

The separate process buys no isolation on one GPU. The slot is slower for the judge (about 2 times). Three runs per condition is thin.

### Memory

| Item | Resident |
|---|---|
| Judge Qwen3 4B Q4_K_M, own process, scratch, `-c 40960` | 5.56 GB (live process measured 5.95 GB) |
| Chat 35B, one slot, `-c 32768`, idle | 20.72 GB |
| Chat 35B, two slots, `-c 65536` (32,768 each), idle | 21.17 GB |
| Chat 35B, two slots, after one 3,000-token prompt | 21.33 GB |
| Qwen3Guard-Gen-4B Q8_0, `-c 8192` | 5.10 GB (file 4.7 GB; Q4_K_M file is 2.7 GB) |

A second slot on the chat model costs about 0.45 GB, against 5.6 to 5.9 GB for the 4B process. The saving is real but small on a 128 GB machine, and the profile ladder already shares the process on p16.

### Crash case

Chat killed with SIGKILL at 8.2 s and restarted 3 s later; the 20 GB model reloaded from page cache. Judge probes every 0.3 s: the second-slot judge failed 13 probes over 4.3 s (back at 12.5 s); the separate 4B had 0 failures. A cold restart takes longer. On p16 the judge always goes down with chat.

## Recommendation: keep the judge separate, fix the schema, trial the slot for extraction only

1. **Keep the separate 4B process** for every short call. On the 35B the p50 is 1.5 to 3.2 times higher (contradiction 314 against 99 ms, dedupe 481 against 285) and the quick reaction p95 reaches 562 ms against a 700 ms deadline. It also survives a chat restart.
2. **Fix the extraction schema first** (list `offer_withheld`, require the flags). It moved the 4B from 10 to 14 of 20 and from 0 to 4 of 6 sensitive facts, with no new model and no memory.
3. **Do not swap to Qwen3Guard.** It matched but did not beat the 4B with a strict prompt, and it cannot do the judge's jobs. Under `RULES-AND-LEARNED-COMPONENTS.md` it could only run in shadow mode beside the deterministic floors.
4. **Do not use the 4B as a draft** for the 35B-A3B.
5. **Do not use a plain-prompt abliterated slot as a reviewer of anything.** If a slot is used, any review prompt must be the strict one.
6. **Do not remove the role.** Memory extraction alone runs on every turn.

Not claimed: that the 35B is a better judge overall (it is 5 to 6 cases better of 91 on one run each, slower on short calls, and the difference is mostly extraction and picture words), or that either model is safe as a gate.

## Part 4: expansion ideas, ranked

Constraints: a learned component never sits in the safety, consent or privacy path, and a model judge is a trend line, never a gate (`RULES-AND-LEARNED-COMPONENTS.md`); classifier labels never come from a small local model; the Stack knows nothing about people, so any age band or household policy stays in Home and reaches the Stack only as prompt text Home composed.

1. **Fix the extraction schema** (prerequisite, not new work). No latency. Honors the rule: it only adds withholding.
2. **Memory extraction on a stronger lane** (the chat model's second slot, run when idle): 14 against 10 to 11 of 20, no reply waits on it, +0.45 GB. Risk: it costs chat about 19 percent decode speed while it runs, so keep the "yield to a live turn" behavior. Measure again after the schema fix, since the gap may narrow.
3. **Picture words question on the 35B**: 8 of 8 against 5 of 8, 157 ms p50 either way, but it blocks the start of a picture, so keep the 30 s timeout and the 4B fallback.
4. **Shadow-mode content classifier beside the deterministic floors** (a strict-prompt 4B or Qwen3Guard-Gen-0.6B or 4B), after release, counting disagreements with the rules. No latency for the person; the rules doc allows it until its false-positive rate beats the rule's. Never a gate; Stack hosts a generic role and Home supplies the policy text.
5. **Nightly audit of released replies with a larger guard** (gpt-oss-safeguard-20b at 11.6 GB, or Qwen3Guard-8B) as a trend line only, on synthetic or consented data, never as a gate.

Not worth doing: tool-call validation and routing (code and schema already decide), claim checks on the 35B (blocks the reply and is 2 times slower for one more case), titles (the 4B is as good), moderation of generated image prompts by a model in the path (it breaks the learned-component rule; shadow only, as in item 4).

## Files and cleanup

Scripts and results: `scripts/bench/judge-eval/` (`run.ts`, `contention.ts`, `crash.ts`, `serve.sh`, `orchestrate-contention-and-crash.sh`, case files, `results/`). The guard weights in `~/scratch/maipai-weights/judge-eval/` are removed after this note, per the disk rule; the pinned URL and sha256 above re-create them.

## Sources

[Open WebUI task models](https://docs.openwebui.com/features/administration/task-models) · [LibreChat](https://www.librechat.ai/docs/configuration/librechat_yaml/object_structure/shared_endpoint_settings) · [Home Assistant](https://www.home-assistant.io/blog/2025/09/11/ai-in-home-assistant) · [Qwen3Guard-Gen-4B](https://huggingface.co/Qwen/Qwen3Guard-Gen-4B) · [Qwen3Guard report](https://arxiv.org/abs/2510.14276) · [gpt-oss-safeguard](https://openai.com/index/introducing-gpt-oss-safeguard/) · [Llama Guard 4](https://huggingface.co/meta-llama/Llama-Guard-4-12B) · [ShieldGemma](https://huggingface.co/google/shieldgemma-2b) · [Granite Guardian](https://huggingface.co/ibm-granite/granite-guardian-3.3-8b) · [NeMo Guardrails](https://github.com/NVIDIA-NeMo/Guardrails) · [Self-preference](https://arxiv.org/abs/2404.13076) · [Great Models Think Alike](https://arxiv.org/abs/2502.04313) · [llama.cpp server](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md) · [slot discussion](https://github.com/ggml-org/llama.cpp/discussions/22658) · [speculative docs](https://github.com/ggml-org/llama.cpp/blob/master/docs/speculative.md) · [draft on MoE bench](https://hackmd.io/@thc1006/SJly6IE6Wx.md)
