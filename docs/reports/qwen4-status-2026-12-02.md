# Qwen4 for MaiPai Home: status, fit and what to do (2026-12-02)

Read-only research. Strength tags: (official) Qwen or Alibaba's own card, blog or repo; (vendor) a self-reported benchmark; (independent) a third party ran it; (secondary) a blog or news write-up; (checked) I verified it today against the Hugging Face or GitHub API; (inference) my own reasoning, not measured.

## Bottom line

No Qwen4 model has open weights today. The only Qwen4 model is the hosted Qwen4-Max, which is useless to a local-only hub. The surprise is that we already run the Qwen4 architecture: Qwen3.8-Flash-Next, our Max lane, is officially "the experimental preview of the architecture that will underpin Qwen4" and its model type is `qwen4_exp`. So engine support for Qwen4 is mostly in place already, and the first open Qwen4 model (most likely a 27B) should be runnable and abliterated within days of release. Recommendation: watch with an automated trigger, do not switch anything now, and have the vet run ready so a release becomes a one-week decision.

## 1. Status

**Qwen4-Max (hosted only).** Generally available 2026-11-16 on QwenCloud and Model Studio as `qwen4-max`, after a preview (official, Alibaba Cloud blog). About 2.4T total parameters, about 71B active per token, plus 328B n-gram embedding parameters; mixture of experts; native vision; a 1M-token window (official). Thinking is on by default with effort levels low, high and xhigh; launch scores are at xhigh (secondary, llm-stats, reading Alibaba's docs). Closed weights, no licence; $1.50 and $4.50 per million tokens in and out (official).

**Open weights: none.** Checked today:
- The Hugging Face `Qwen` org has no Qwen4 repo. Its newest language model is Qwen3.8-Flash-Next (2026-08-24); its newest repo of any kind is Qwen-Image-2.1-Turbo (2026-10-09) (checked).
- The `QwenLM` GitHub org's newest repo is Qwen-Live-Delivery-Plugin (2026-11-14). It has no Qwen4 repo (checked).
- The Qwen4-Max launch post says smaller Qwen4 models "will be open-sourced soon", with no names or dates (secondary, several write-ups agree).

**Roadmap.** On 2026-09-22 at the Yunqi conference, Dayiheng Liu, the new head of Qwen, said:
- Qwen4 is in training on a new architecture.
- The 27B tier will be the first Qwen4 model opened.
- Qwen 4.5 and 5 are planned at 5 to 10T parameters.

He gave no dates and no licence (secondary: NYU Shanghai RITS, citing 36Kr). Blogs predicted the 27B for late November to the first week of December; that window has passed with nothing (secondary). The rumored tiers are Max, Plus, Flash and 27B (secondary). The "Qwen4-Flash: 125B total, 6B active, 51B n-gram" figures circulating online are exactly Qwen3.8-Flash-Next's card numbers, so treat them as a guess, not a leak (inference).

**The architecture already exists in the open (official, Flash-Next card).** Qwen3.8-Flash-Next has:
- 125B mixture of experts with 6B active (512 experts, 10 routed plus 1 shared), plus a 51B n-gram embedding and a 4B multi-token-prediction (MTP) head; the safetensors hold 180.0B parameters in all (checked). Our "177B" label is close.
- Gated DeltaNet linear attention interleaved 3 to 1 with Qwen Sparse Attention (QSA), plus a gated residual.
- A 262,144-token native window, extendable to 1M, and a vision encoder.
- Licence `qwen-community-1.0`, not Apache-2.0 (checked). Expect the same licence on Qwen4 open weights (inference).

## 2. Evidence

- **Vendor only (Alibaba, xhigh):** Qwen4-Max beats Qwen3.8-Max on all 13 shared rows, for example Terminal-Bench 4.0 48.5 against 38.9 and DeepSWE 75.7 against 69.3. It trails Claude Opus 5.5 on 9 of 14 rows. Not a common harness.
- **Independent (Artificial Analysis):** Intelligence Index for Qwen4-Max 43 (rank 51 of 97), Qwen3.8-Flash-Next 28, Qwen3.8-27B 20. Qwen4-Max is very verbose: 127M output tokens on the index against a median of 67.7M, about 32 minutes per task.
- **No data exists** for any Qwen4 model against Qwen3.6-35B-A3B, Gemma 4 or Inkling 2 Mini, on any public harness. Nobody has published chat-quality, instruction-following or long-context numbers. Every Qwen4-27B "benchmark" or "VRAM" page I found is speculation.
- **Relevance:** Max's numbers say little about a 27B. The 2.4T-to-27B gap is too large to transfer (inference). The verbosity finding matters: if the open sizes share it, thinking budgets and the decode cost per answer rise (inference).

## 3. Local fit when weights land

**Engines are ready because `qwen4_exp` already shipped (checked):**
- llama.cpp has `LLM_ARCH_QWEN4` in `src/llama-arch.h`, plus Qwen4 sparse flash attention on CUDA.
- mlx-lm merged Flash-Next (`qwen4_exp`) support on 2026-08-26 and sparse QSA on 2026-11-26. An open pull request from 2026-11-30 adds an `indexed_attention` layer type, a hint that a variant is expected.
- Transformers has several open Qwen4-Exp pull requests, and `trl-internal-testing/tiny-Qwen4ExpForConditionalGeneration` appeared on 2026-11-27 (a test fixture: tooling prep, not a release).
- Splash already runs Flash-Next here at 81 tok/s with a draft (measured here, per the 2026-12-02 review). oMLX remains unproven (inference).

**A dense Qwen4-27B (the likely first release), on 128 GB (inference):**
- About 16 to 17 GB at Q4_K_M and about 29 GB at Q8_0. The hybrid linear attention keeps the KV cache small. An n-gram table, if present, can be streamed or offloaded.
- Decode is memory-bound: about 30 tok/s at Q4 without a draft on M5 Max bandwidth (inference), and about 45 to 60 with its MTP head or a DFlash draft (inference).
- That is far below the live Standard model's 149 tok/s (measured here), so a dense 27B competes with Boost and Coding (Qwen3.8-27B), not with Standard.

**If a smaller mixture-of-experts tier opens (inference):** something like a 30B to 40B model with about 3B active would be the real Standard contender. Nothing has been announced.

**Day-one quantizations:** Flash-Next got GGUF and MLX builds within 1 to 2 days (checked: `vcruz305` GGUF 2026-08-25; TensorFold MLX 4-bit 2026-08-26, 184k downloads).

**Name-squatting is already heavy (checked):**
- 52 repos match "Qwen4-27B". The ones I opened are empty placeholders, including two "Uncensored" ones.
- `NeuralNet-Hub/Qwen4-Flash-Next-Uncensored-NVFP4` names a base model that does not exist.
- `Lord-H4D3ZS/qwen4-neon-abliterated` (7,188 downloads) is really a Qwen3.6-35B-A3B fine-tune, and it ships macOS arm64 executables beside the GGUF.
- `gxunda/Qwen4-*-Upcycle` repos are community grafts of the new architecture onto Qwen3.6 and 3.8.

None of these are Qwen4. Load only repos whose base model is in the `Qwen` org.

## 4. Abliteration

Past lags, from Hugging Face creation dates (checked):

| Base release | First abliterated build | huihui-ai (our publisher) |
|---|---|---|
| Qwen3.6-35B-A3B, 2026-04-15 | 2026-04-16 (Heretic GGUF, 1 day) | not measured |
| Qwen3.8-27B, repo 2026-08-05 | 2026-08-14 | 2026-08-16 |
| Qwen3.8-Flash-Next, 2026-08-24 | 2026-08-26 (GGUF, 2 days) | GGUF 2026-09-06 (13 days), v2 2026-10-11 |

- **Why speed is likely:** abliteration of the Qwen4 architecture is already proven on Flash-Next, with 183 abliterated and 36 Heretic repos (checked). Expect first builds within 1 to 3 days and huihui within about 2 weeks (inference).
- **Risks:** early builds are small publishers with self-reported refusal numbers. The new parts (gated residual branches, n-gram embeddings, the MTP head) give a naive refusal-direction edit more places to break coherence or leave the MTP head mismatched, which would cut draft acceptance (inference). Huihui needed a v2 for Flash-Next, which fits that risk.

## 5. Small models for other roles

Nothing is announced: no Qwen4 4B, VL, embedding or reranker model (secondary, search found none). Flash-Next and Max are natively multimodal, so open Qwen4 sizes will likely read images, which could fold the Qwen3-VL-4B picture-reader role into the chat model for adults (inference). Keep Qwen3-4B as judge and Qwen3-VL-4B as reader, and judge the embedder and reranker against current options (Qwen3-Embedding-0.6B), not Qwen4.

## 6. Recommendation

**Now:** watch; switch nothing. Two cheap actions:
1. Add a poll of `huggingface.co/api/models?author=Qwen&search=Qwen4` (daily) to whatever already watches Splash releases. Alert only on repos in the `Qwen` org.
2. Write the vet record template ahead of time, so the vet starts the day weights land.

**Triggers to act:**
- **(a)** An official `Qwen/Qwen4-*` repo appears with a LICENSE file. Read the licence the same day.
- **(b)** A GGUF or MLX build appears from a known quantizer, plus a Splash release that names the model or loads it unchanged.
- **(c)** An abliterated build appears from huihui-ai or another publisher we have already vetted.

**Vet plan, about one week after (a) and (b):**
1. Day 0 to 1, **MODEL-VET-01**: stock build in Splash. Check that the chat template, tool calls, thinking switch, MTP or draft acceptance, memory at Q4 and Q8, and real window all work.
2. Day 1 to 3, **CHAT-AB-01** against the current Standard (Qwen3.6-35B-A3B) and Boost (Qwen3.8-27B). Then run the **ChatGPT-gap harness** on the same prompts, and log tok/s, first-token time and answer length (verbosity).
3. Day 3 to 5, when (c) lands, rerun on the abliterated build. Score the refusal rate on the adult set, quality loss against stock (same harness), and draft acceptance. This closes **MODEL-VET-02** for whichever build wins.
4. **TIER-EVAL-05**: place the model by measured speed and quality. My prior is Boost and Coding for a dense 27B, and Standard only for a small mixture-of-experts tier (inference).
5. If the model reads pictures, run **judge-eval** only when a small Qwen4 judge appears, and score its picture reading against Qwen3-VL-4B.

**Rule notes (tested on merit, not taken as given):**
- **Rule 3 (each model on its own settings):** a new model needs its own sampling record sourced from its card. That is sound and costs nothing, so keep it.
- **Rule 13 (measured, not argued):** the plan above is the rule. It is right, and it also catches the gap that the live Standard model still has no CHAT-AB-01 record.
- **Rule 11 (only our own tested Stack components run models):** this blocks loading community Qwen4 repos directly. Given the squatting and bundled binaries above, the rule looks correct, not outdated.
- **Minors (rule 10 and E6):** an abliterated chat model leaves all child and teen protection to Home's output gate. On merit, minors' turns are safer on a stock (non-abliterated) build of the same model, so that the model's own refusals and the gate both apply. If memory allows a second resident build, put only the stock build in the minor's list (E6). This adds to the rules and conflicts with none. CHAT-AB-01's child turn must run on whichever build serves minors.
- **Stale claim:** the lineup memory note (2026-11-17) says the main chat model is the huihui Qwen3.8-27B. The 2026-12-02 review found Qwen3.6-35B-A3B live as Standard. One of them is outdated; settle it before any A/B baseline is chosen.

Sources: https://huggingface.co/Qwen/Qwen3.8-Flash-Next, https://huggingface.co/api/models?search=qwen4, https://www.alibabacloud.com/blog/qwen4-max-explained-what-alibaba-clouds-new-flagship-model-can-do_603825, https://llm-stats.com/blog/research/qwen4-max-launch, https://rits.shanghai.nyu.edu/ai/qwen-restates-its-open-weight-promise-max-tier-still-closed/, https://artificialanalysis.ai/zh/models/qwen4-max, https://github.com/ml-explore/mlx-lm/pull/2112, https://github.com/ggml-org/llama.cpp/pull/28770, https://help.apiyi.com/en/qwen4-series-progress-max-api-27b-open-weights-en.html
