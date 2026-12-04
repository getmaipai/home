# Local model program: index and decisions (2026-12-02)

Status: research and design only. No code has been written; Jesse says when building starts.

## Documents

Start here: [final report](final-report-2026-12-02.md) (one page), then the [decision sheet](decision-sheet-2026-12-02.md) (fix-first list, tests, verdicts, rule changes, do-not-build).

- [Local model review](local-model-review-2026-12-02.md): what runs today, what changed outside, 10 ranked suggestions.
- [ChatGPT gap harness design](chatgpt-gap-harness-design-2026-12-02.md): how to compare local answers with the ChatGPT export.
- [Loops, uncertainty and research](loops-uncertainty-research-2026-12-02.md): looping, self-improvement, knowing when it does not know, research and merging, new approaches, ranked first steps.
- [Tool routers and small encoders](tool-routers-and-small-encoders-2026-12-02.md): verdicts on tool shortlists (partly) and MiniLM-class models (reranker yes, MiniLM no).
- [Decision models and repetition loops](decision-models-and-looping-2026-12-02.md): Jev-style typed decisions (judge side only) and token-loop exposure in coding and Max.
- [Qwen4 status](qwen4-status-2026-12-02.md): no open Qwen4 weights yet; our Max model is already the Qwen4 architecture preview; watch plan.
- [Looping, independent research](looping-independent-research-2026-12-02.md): repetition, thinking runaway, agent, improvement and learning loops; engine-level repetition stop and DRY.
- [Unconstrained critique (Fable)](unconstrained-critique-2026-12-02.md): which earlier verdicts and rules hold up, the from-scratch design, a roadmap split by rule fit.
- [Context, thinking, decoding](context-thinking-decoding-2026-12-02.md): append-only prompt cache fix, thinking budget sweep, window sizing, decoding options.
- [Free gains and CPU/GPU placement](free-gains-and-placement-2026-12-02.md): persistent cache, judge window, idle scheduling, what stays on CPU.
- [Agent harnesses (Hermes, OpenClaw and others)](agent-harnesses-2026-12-02.md): patterns to port, security lessons, Hermes models not worth a benchmark.
- [Coding gap research](coding-gap-research-2026-12-02.md): why local coding trails Luna (settings, weights, harness), model options, ranked fixes with kill tests.
- [Coding gap harness design](coding-gap-harness-design-2026-12-02.md): task corpus (5,307 candidate commits, 55 replayable lane tasks), arms, metrics, discovered issues in the lane.
- [Dynamic boost and rapid ruling (Fable)](dynamic-boost-and-rapid-ruling-2026-12-02.md): DART-based escalation design; corrected statistics for fast rule-in/out.
- [Adopt or build: existing projects](existing-projects-adopt-or-build-2026-12-02.md): what mature tools already do (Splash controls, Inspect AI, llama-server router mode, Kapitsa) and what to keep.
- [Astra review (Codex GPT-6 Astra, independent)](astra-review-2026-12-02.md): its own verdict, errors found in the pack, top 10 actions, addendum on hand-over to follow.
- [Astra addendum: hand over and retire](astra-addendum-hand-over-2026-12-02.md): its verdict on the 16 components, what the inventory missed, retirement rule check.
- [Final ruling (Fable)](final-ruling-2026-12-02.md): judgment of every Astra criticism, one reconciled 12-item plan, final hand-over verdicts, sheet repairs, decisions.
- [Hand over and retire](hand-over-and-retire-2026-12-02.md): components a mature tool already does, what we delete after a parity test, what we keep and why.

## Decisions so far (Jesse, 2026-12-02)

- Reference era for the ChatGPT comparison: answers from 2025-06 onward.
- Side tests in v1: add both web and vision strata (30 prompts each), reported apart from the 180 core text prompts.
- Max model: skipped in v1; compare Standard, Boost and the presentation shim first.
- Judge: undecided. Jesse asked what "tens of dollars" means; see the cost note below.
- Defaults assumed unless changed: project chats stay out of v1; Jesse votes on 40 blind pairs to calibrate the judges.

## Judge cost note

About 1,900 judgments, roughly 4.5 million tokens, almost all input (prompt, history, two answers). At a mid-tier frontier price of about 3 dollars per million input tokens and 15 per million output, that is roughly 15 to 30 dollars for the full run, and one run per round of changes. A local-only judge costs nothing.

## Standing rules that shape this work

- Rule 1: the model decides when to search; no wording classifiers. Rejects a chat router or an automatic think-harder gate.
- Everything stays local; a cloud judge sees only redacted prompts, and only if Jesse allows it.
- All engine and model changes are Stack work and need CHAT-AB-01 numbers before any claim.

## Addendum: Jev and the open alternatives

Jev is TypeSafe AI's hosted decision model: it returns a choice or score with a confidence value instead of prose. Hosted means it cannot run in the home. KDnuggets lists five open alternatives (source: kdnuggets.com, "5 free open-source alternatives to Jev"):

| Model | Size | Licence | Local fit |
|---|---|---|---|
| H2O-Lightning-4B | 4B | Apache-2.0 | GGUF published; the best judge-role candidate (same size as today's judge) |
| Kev (jaredpalmer/kev) | 0.8B to 27B, Qwen-based | Apache-2.0 | Jev-compatible API, fine-tunable; GGUF not confirmed |
| Mammoth-1 | 27B, Qwen3.5-based | MIT | Fits in 128 GB; classification, ranking, routing |
| vLLM Semantic Router D3 | 0.6B to 27B | not stated | vLLM-served; check licence and Apple Silicon support |
| pplx-decider v1.2 | 27B | Apache-2.0 | Repo needs authenticated access; skip for now |

Use: judge and grounding-checker roles with confidence outputs (loops report items 2 and 3). Never to choose tools or searches (rule 1). All numbers are vendor claims until measured in `JUDGE-QUALITY-01`.

## Addendum: Codex capacity (Jesse, 2026-12-02)

Jesse has Codex on a ChatGPT plan with full usage left, shared across Codex and other plan features. Consequences: building goes Codex first per the routing rule; a Codex-served frontier judge for the 180 core pairs would cost no API dollars (OpenAI already holds these chats), subject to the redaction pass and the dispatch path, never a direct `codex exec`.

## Judge decision, corrected (Jesse, 2026-12-02)

The reviewed chats already live in Jesse's own ChatGPT account, and Codex runs under that same account, so a Codex judge reads only text OpenAI already holds. This reverses the earlier note that dropped it. Plan: Max judges every pair locally; Codex (through the dispatch path, never a direct `codex exec`) judges the 180 core pairs as calibration, using plan capacity instead of API dollars. Limits: only prompts from Jesse's own export, never household data from the live hub; this is a one-off evaluation run by the owner, not a shipped feature, so the product promise (nothing leaves the home) is unchanged; the frontier judge still gets the redaction pass for names and contact details.
