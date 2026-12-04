# Decision models and looping: opinion and bench plan (2026-12-02)

Read-only. Nothing was edited, downloaded or run against an engine. Tags: (vendor) a publisher's own number, (API) read from the HuggingFace API today, (code) read in the Home worktree, the Stack checkout or the installed engine files, (not run) supported by documents but not exercised.

## Bottom line

- **A: partly yes.** Use the ability (a typed answer with a probability, read from logits in one forward pass), but it does not need a new model to start. Both pinned engines already do it: the installed Splash 1.7.0 has `/v1/systemone` and `/v1/judgments`, which score options on whatever model is loaded (code), and llama-server b12589 serves `/v1/systemone` for decision GGUF files and returns logprobs for ordinary models. The Stack exposes none of it (code: no `systemone`, `judgments` or `logprobs` in `stack/backend/src`).
- **Where:** the judge side only. Never a search, tool, model or thinking chooser.
- **B: chat is mostly covered; coding and Max are exposed.** Coding runs with presence penalty 0, the Stack drops every sampler a client sends, and Splash has no DRY. Nothing measures loops today.

## Question A: should we use decision models

### Role by role

| Role | Verdict | Why |
|---|---|---|
| Claim and grounding check | Yes, first | A yes or no with the evidence in hand; today's judge is weak; a probability lets us accept, drop or escalate |
| Memory write: keep or drop, stated or passing mention, dedupe, contradiction | Yes, as a gate | `DEDUPE_SCHEMA` and `CONTRA_SCHEMA` are already choices (code); extracting the fact stays generative |
| Reply parity, persona checks, page kind | Yes | Finite options, background work |
| Quick reactions | Maybe, last | A choice among a fixed set; low value |
| Titles, reminder parsing | No | Generation and extraction; schema output is the right tool |
| Search-or-not signal | Shadow only | Rule 1: a number with no text, plus the one existing rescue |
| Model or tier routing, think-harder gate | No | The pattern rule 1 rejects; at 399 ms first token there is nothing to save |
| Adult content screen | No, forbidden | "A classifier that blocks an adult" for a non-CSAM category breaks the adult-content rule |
| Child and teen screens | Not now | Risky surface; best public figure is weak (D3-mini, 0.69 balanced accuracy on a safety judge bench, vendor); it could only add a signal, never replace the fixed floor (rule 0) |

It adds a number to each verdict and removes decode time. It replaces nothing until it wins a bench.

### Rule lines

- **Rule 1.** Allowed: scoring an output or a record after the fact (the reply, the page or the memory candidate exists). Allowed in shadow: a search-need score that changes no turn, except the written-turn rescue above a recorded threshold. Forbidden: any model, however well calibrated, that reads the person's wording before generation to pick a tool, a search, a model or a thinking level. Scoring the model's own draft answer is the architect's call.
- **Rule 2.** The probability must be the engine's own, so this is a Stack route over the engine endpoint.
- **Rules 11, 13, E1 to E7.** Pins, downloads and the route are Stack work; no claim without numbers.
- **Learned components.** The org rule needs a measured false-positive rate before shadow mode. No candidate publishes a calibration error.

### Candidates

| Candidate | Size, base | License | Local files (API) | On our engines | Evidence |
|---|---|---|---|---|---|
| H2O-Lightning-4B | 4B, Qwen3.5-4B | Apache-2.0 | Official GGUF: Q4_K_M 2.71 GB, Q8_0 4.48 GB; community MLX | Yes (not run): needs llama.cpp build 11773 or later, we pin b12589; llama-server serves the endpoint itself | Decision Index slice 59.98; 201 of 231 on JevBench at Q4, 98.5% same answer as full precision (vendor) |
| Kev-4B | 4B, Qwen3.5-4B-Base, LoRA plus pointer head | Apache-2.0 | `ggml-org/Kev-4B-GGUF`: Q4_K_M 3.03 GB, Q8_0 4.48 GB; own MLX server | Yes (not run): in llama.cpp PR 29818, merged 2026-10-02 | 38.0 on its held-out index against 54.0 for hosted Jev; automates 0.52 to 0.69 of decisions at a 5% error budget; 721 ms for five questions on an M5 (vendor, checked by its CI); documented fine-tune path |
| vLLM D3-mini | 4.5B, Qwen3.5-4B | Apache-2.0 | `ggml-org/vllm-d3-mini-GGUF`: Q4_K_M 3.71 GB | Probably (not run) | Decision Index 52.6, Brier 0.12 (vendor) |
| pplx-decider | 27B; Flash 4B | Apache-2.0 | 27B safetensors; Flash GGUF Q8 5.16 GB | Doubtful: the card says default causal inference does not reproduce it; its package is CUDA | 69.42 for the 27B (Baseten's run) |
| Mammoth-1 | 27B, Qwen3.5-27B | MIT plus Apache-2.0 | 54.7 GB; community GGUF only | No: its runtime needs a CUDA GPU; bidirectional attention | 71.24 (its publisher's run) |
| **Resident 35B through Splash `/v1/systemone`** | 35B | ours | loaded | Yes (code): logits at single-token answer slots, thinking off, 16 options, 64 questions per call; labeled "uncalibrated as decision confidence" | none yet |
| **Qwen3-4B judge, schema plus logprobs** | 4B | ours | loaded | Yes on llama-server; Splash refuses `logprobs` with a 400 (code) | 33.3% precision, 40.0% recall on record |

Skipped: D3-turbo 27B and Clef-Flash 9B (too large for a resident judge), JevStyle (needs its own scorer; its page says a TF-IDF classifier beat the 0.8B), StartLux-Decision (non-commercial). The KDnuggets list (2026-11-13) adds no measurements; its scores are Baseten's.

Corrections to the program doc: D3 is Apache-2.0; Mammoth is MIT plus Apache-2.0 and CUDA-only; the pplx-decider repo answered the public API without a token; Kev GGUF files exist.

Three points shape the pick. A 27B decision model cannot stay resident beside chat, which defeats a per-turn judge. A controlled study in our notes found backbone size matters more than the decision head, which favors the resident 35B. And a decision file does not replace the judge process, which also serves titles, reminders and Reduced chat, so a specialist adds 3 to 5 GB.

### Shortlist

1. **The resident 35B through Splash's own endpoint.** No weights, largest backbone.
2. **H2O-Lightning-4B, Q8_0.** Best 4B claim, official GGUF, native endpoint.
3. **Kev-4B.** Lower claimed scores, the most candid card, and the clearest path to training on our own labels.

Reserve: D3-mini.

### Minimal bench plan (JUDGE-QUALITY-01, `judge-eval.ts`)

- **Fix the ruler first.** `memory-household-01.json` has 30 cases (code). One flipped case is 3.3 points, so it cannot separate arms. Build about 200 decision rows: memory keep or drop, sentence plus quote with supported or not, dedupe and contradiction pairs, parity pairs. Max writes labels offline; Jesse's 40 blind votes check them. Rows from real turns stay in `data-scratch`.
- **Arms.** A0 today's Qwen3-4B with schema. A1 the same with the verdict as one constrained token and its logprob. A2 the 35B through Splash scoring. A3 H2O-Lightning-4B. A4 Kev-4B. Add plain Qwen3.5-4B with schema (already planned) to separate backbone from decision training.
- **Order.** A1 and A2 first; they cost nothing. Download only if they leave a gap.
- **Measures.** Precision, recall, F1; AUROC; Brier and calibration error after one temperature per question type fitted on a held-out split; share of decisions automated at a 5% error budget; seconds per decision; resident GB; for A2, chat first-token time while judging.
- **Bar.** Beat A1 outside the paired interval on F1, or automate 20 points more at the same error. Then confirm on memory capture and unsupported-claim rate. Side processes only, off the live hub.

### If nothing beats the 4B with schema plus calibrated logprobs

Keep the model and adopt the interface. Make each judge verdict a constrained choice with a probability, fit a temperature per question type, accept above the threshold and send the unsure rest to the 35B at background priority. Then try the generalist swap the review lists (Qwen3.5-4B, Gemma 4 E4B). If a specialist is still wanted, train one on Max-written household labels with the Kev recipe; those weights never leave the home. Revisit the published families when one ships an independent calibration study.

## Question B: looping

### What the article says

explainx.ai, Yash Thakker, 2026-07-04. It is about token-level repetition: a quantized local model that starts repeating itself partway through a long task. Its claims: much of the damage blamed on 4-bit and pruned quantization can be fixed at the sampler; turn on DRY (penalizes repeated sequences, not single tokens) and top-n-sigma, with XTC for variety; llama.cpp ships them but wrappers often hide them; small dense models lose tool-call format on long tasks, so keep tasks short or use a mixture-of-experts model. It gives no sampler numbers. On sandboxing: engine on the host, only the tool-running harness in a microVM or VM. One correction: DRY's multiplier defaults to 0 in llama.cpp, so it does nothing until set.

### Are we exposed

- **Chat (35B Q4_K_M, Splash): low.** 0.7, 0.8, 20 with presence penalty 1.5 is the card's own set against repetition. Home adds a 1,536-token reply ceiling that the code calls a runaway backstop, wall-clock deadlines for child, teen and spoken turns, a cross-turn repetition guard (REP-01, `guards.ts`) and a 12-search cap. Thinking is 0 by default and 512 when toggled, under the Stack's 2,000 ceiling. Open cost: presence 1.5 also pushes against text that must repeat (tables, code). Rule 3 asks for a repetition measurement and none is on record for this model (MODEL-VET-02).
- **Coding (27B UD-Q4_K_M, Splash): exposed.** 1.0, 0.95, 20 with presence 0.0 means no repetition control, and the Stack drops `min_p`, `repeat_penalty` and `frequency_penalty` from any client (code: `codingWire.ts`). This is the article's exact case: a dense 27B at 4-bit on long agent tasks in the Pi harness. The protection is outside the sampler: the 2,000 thinking ceiling (our bench: capped 10 of 10, uncapped lost 3) and pi-lane's guards (third identical tool call blocked, 50 steps, 64,000 prompt tokens, a five-minute quiet watchdog). The watchdog looks for silence, so a model busily repeating text does not trip it.
- **Max (177B UD-IQ4_XS): most exposed.** Lowest precision, long jobs, and its sampling source reads "the Flash Next card was not checked" (code).
- **Judge (4B):** schema output at temperature 0.1 can loop inside a string until the ceiling; Home retries once at a larger ceiling (code, `llm.ts`).
- **Engine support.** Splash 1.7.0 accepts temperature, top_p, top_k, presence, frequency, repetition penalty and min_p. No DRY, XTC or top-n-sigma, and no loop detector; releases through 1.7.5 mention none. llama-server b12589 has DRY, off.
- **Drafts.** Draft tokens are verified by the main model, so they should not cause loops, but a loop is predictable, so the ceiling is spent faster. Not measured.

### Evidence in our notes

A style-adapter bench saw a completion pass 5,700 tokens with no stop and capped itself at 600 (`docs/dev.md`). A picture-tool run recorded "degenerate text" with a repeated heading. REP-01 exists because the old 8B repeated a date five times in one evening. `films/plan.ts` re-asks because "the model sometimes degenerates". Nothing is on record for the live 35B either way.

### What to test

1. **Count first.** Log finish reason, reply tokens against the ceiling and thinking tokens against the budget, numbers only. A `length` finish on written chat is the cheapest loop alarm.
2. **A loop probe set**, about 25 prompts, 3 repeats, on Standard, Boost, coding and Max: long tables, a long code file, a tool session past 60k tokens, schema output with long strings, thinking at 2,000 and 4,000. Score the share of 20-token windows already seen, length finishes and identical tool calls.
3. **Coding sampler A/B** on what Splash supports (min_p 0.05, repetition penalty 1.05, a small frequency penalty), scored on the coding bench too, since penalties can damage code. A winner goes into the model's record with its source (rule 3).
4. **A Stack-side stream guard**: stop when a long span repeats several times, return a distinct finish reason, retry once with a new seed. It reads tokens, not meaning, so rule 1 is untouched; the architect confirms it is a backstop under rule 5.
5. **Max:** read the Flash Next card, then run the probe set.
6. **DRY:** ask for it upstream; a llama-server arm with DRY is a diagnostic only (27.6 against 124 tokens per second).

Sandboxing: pi-lane has the article's shape (engine on the host; the agent under a profile with network denied except loopback and writes limited to listed files). That is a process sandbox, weaker than a VM, adequate for a scoped lane. Home coding mode's safety tests (CODE-SAFE-01, 03) are open.

### Not the earlier meaning of "looping"

The loops report used the word for agent patterns (generate, check, revise) and found a loop helps only when the check is outside the model. This section is about a decoding failure inside one generation. They meet in one place: an agent guard (identical tool calls, step caps) catches repeated actions, and a sampler or stream guard catches repeated text. We have the first and lack the second.

## Not verified

No endpoint was called and no model run. Decision GGUF support on b12589 comes from cards and the merged PR. Splash's scoring endpoint was read in the installed 1.7.0 source only. Every benchmark number is a publisher's. The Qwen3.6 card's presence-penalty wording was not re-read.

## Sources

- https://www.kdnuggets.com/5-free-open-source-alternatives-to-jev
- https://explainx.ai/blog/fix-local-llm-looping-samplers-sandboxing-2026
- https://huggingface.co/h2oai/h2o-lightning-4b-gguf
- https://github.com/jaredpalmer/kev
- https://huggingface.co/ggml-org/Kev-4B-GGUF
- https://github.com/ggml-org/llama.cpp/pull/29818
- https://huggingface.co/baselabs/mammoth-1
- https://huggingface.co/vllm-sr/d3-mini
- https://huggingface.co/perplexity-ai/pplx-decider-flash-v1.3
- https://github.com/lawrence3699/jev-style
- https://github.com/incoai/splash/releases
