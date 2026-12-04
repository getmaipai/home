# Astra addendum: hand over and retire

The direction is right: retire duplicated mechanics after proving the replacement. The inventory too often treats an entire subsystem as indivisible. Keep household policy, but challenge its supporting plumbing.

Evidence: **M** = measured in the pack, not replicated; **V** = vendor/maintainer documentation; **S** = secondary reporting. Recommendations are judgment. **H** = [retirement inventory](reports/hand-over-and-retire-2026-12-02.md); **EP** = [adopt-or-build report](reports/existing-projects-adopt-or-build-2026-12-02.md). Public documentation below was checked; current main is not proof of pinned-release behavior. No experiments ran.

## 1. Sixteen verdicts

| Row | Verdict and reason, with evidence |
|---|---|
| R1 Thinking | **Disagree: AFTER TEST, partial.** Splash's launch budget is a default, not an overriding ceiling; requests can replace it. Retain household ceiling enforcement and off-mode normalization until proven redundant. V: [server budget contract](https://raw.githubusercontent.com/incoai/splash/main/docs/server.md); pack `repo/stack/codingWire.ts`. |
| R2 Sampling | **Agree: AFTER TEST.** Current docs now specify repeatable `--sampling-default`, including presence penalty; pinned support remains unverified. Defaults also permit request overrides, unlike today's coding pin. V: [sampling contract](https://raw.githubusercontent.com/incoai/splash/main/docs/api.md); H R2. |
| R3 Idle release | **Agree: AFTER TEST.** Transfer idle mechanics, retain eviction authority; release can refuse a busy engine, so one idle demonstration proves little. V: [release endpoint](https://raw.githubusercontent.com/incoai/splash/main/docs/api.md); H R3. |
| R4 Cache diagnostics | **Agree: NOW for observation.** Native reasons improve diagnosis, but `reuse_end` needs `reuse_end_tokens`; a boundary is not the offending text or root cause. V: [usage contract](https://raw.githubusercontent.com/incoai/splash/main/docs/api.md). Zero retirement. |
| R5 Helper router | **Agree: AFTER TEST, demoted.** Removes duplicate child spawning, port allocation and lifecycle bookkeeping, not model processes or memory costs. Governor integration and aggregate health remain; existing llama-server already provides logprobs. V: [multi-process architecture](https://huggingface.co/blog/ggml-org/model-management-in-llamacpp); H's 280-line saving is estimated. |
| R6 Draft pairing | **Agree: KEEP pin/install authority.** Automatic pairing is not verified artifact provenance or faster concurrent service. EP V; D47 unmeasured. |
| R7 Evals | **Agree: AFTER TEST; broaden scope.** Inspect can wrap external agents through sandbox bridges, so TypeScript does not permanently require duplicate runners. Retain Home replay semantics. V: [Agent Bridge](https://inspect.aisi.org.uk/agent-bridge.html); H R7. |
| R8 Prompt tuning | **Agree: AFTER TEST, later.** GEPA replaces optimization labor, not shipped policy; fifty examples cannot support repeated tuning and independent confirmation. V: [GEPA](https://github.com/gepa-ai/gepa); H R8. |
| R9 Research | **Agree: KEEP orchestration for now; reject blanket rationale.** One [archived project](https://github.com/langchain-ai/open_deep_research) does not establish that no mature component is adoptable. V; EP already names another comparison arm. |
| R10 Memory | **Agree: KEEP policy and calibrated floors.** Their necessity does not justify custom indexing or scoring mechanics; language choice alone is insufficient. H R10; [SQLite FTS5](https://www.sqlite.org/fts5.html), V. |
| R11 Tools | **Agree: KEEP authorization and validation.** Engine parsing cannot replace execution allowlists. M: D45, `evidence/splash-1-7-5-bench.md`. |
| R12 Downloads | **Disagree with KEEP everything: AFTER TEST for transport.** Hugging Face supports exact-revision downloads; retain independent hashes, signed manifests and license/credential gates. V: [download API](https://huggingface.co/docs/huggingface_hub/guides/download). |
| R13 Supervisor | **Agree: KEEP for now.** oMLX passthrough, aggregate memory control and draft fidelity remain unproven; wrapper consolidation must reduce total operational burden. EP V and explicitly unverified items. |
| R14 Coding launcher | **Agree: AFTER TEST, narrowly.** Splash connects already-installed agents to a running server; this does not prove equivalent provisioning, recovery or watchdog behavior. V: [launcher contract](https://raw.githubusercontent.com/incoai/splash/main/docs/server.md). |
| R15 Tracing | **Agree: KEEP small emitters now.** Their size does not justify a service migration; standard trace transport remains a separate opportunity. H R15; [OpenTelemetry JS](https://opentelemetry.io/docs/languages/js/), V. |
| R16 Speech | **Agree: provisional KEEP, not a completed evaluation.** Missing research is not evidence of uniqueness; engines can be delegated independently of leases and spoken-output gates. H explicitly says unresearched; speech candidates below. |

The 1,015 net lines are a hypothesis, predominantly estimates. It also excludes R8's roughly 80 added tooling lines: including those gives about 935, before corrected scope. Count deleted responsibilities, new dependencies and maintenance hours alongside lines.

## 2. Missed handover boundaries

These are candidates for established tools' specialist mechanics. Local superiority and actual duplicate code remain unproved; where already adopted, retirement savings are zero.

- **Chat:** native Splash `/apply-template` and token-count endpoints can replace duplicate template/token accounting, if present. [V API](https://raw.githubusercontent.com/incoai/splash/main/docs/api.md). Risk: wire-specific counts, tool framing and context overflow; Home retains turn state and policy.
- **Research:** Mozilla Readability can replace bespoke article extraction; it powers Firefox Reader View. [V](https://github.com/mozilla/readability). Risk: lost tables, dates or citations; it explicitly does not sanitize input. Keep controlled fetching, cleaning and evidence provenance.
- **Memory:** SQLite FTS5/BM25 can replace bespoke lexical indexing/ranking and supply candidates alongside vectors. [V](https://www.sqlite.org/fts5.html). Risk: authorization filtering, stale indexes and deletion leakage; retain person isolation, temporal semantics and calibrated fusion.
- **Coding:** mini-SWE-agent is an alternative execution-loop arm, beyond replacing a launcher. [V](https://github.com/SWE-agent/mini-swe-agent). Retire overlapping loop/retry machinery only after matched tasks; risk: permissions, dependency exposure, hidden-test leakage and regressions on complete features.
- **Evals:** Inspect eval sets and bridges can replace scheduling, resume handling and review artifacts across raw and product arms. [V](https://inspect.aisi.org.uk/eval-sets.html). Risk: silently changing model calls or losing Home timings; keep task isolation and statistical decisions.
- **Tracing:** OpenTelemetry can replace bespoke propagation/export plumbing without immediately adding Phoenix. [V](https://opentelemetry.io/docs/languages/js/). Risk: Bun compatibility is unproven by Node support; automatic attributes can violate rule 6a.
- **Prompt optimization:** GEPA should own candidate search and feedback bookkeeping, including coding instructions once measurable. [V](https://github.com/gepa-ai/gepa). Risk: benchmark overfitting and private examples; retain approved prompts and untouched tests.
- **Serving:** Splash documents internal crash recovery/backoff. Audit overlap with supervisor retries separately from R3/R5. [V](https://raw.githubusercontent.com/incoai/splash/main/docs/server.md). Risk: nested restart storms; retain outer process supervision and global resource authority.
- **Cache:** native engine prefix storage should own persistence/eviction mechanics instead of any custom KV store. [V Splash](https://raw.githubusercontent.com/incoai/splash/main/docs/server.md). Risk: cross-person reuse, deletion and temporary sessions; no semantic answer cache.
- **Speech:** whisper.cpp supplies Apple Silicon STT; Piper supplies local synthesis and phonemization. [V whisper.cpp](https://github.com/ggml-org/whisper.cpp), [V Piper](https://github.com/OHF-Voice/piper1-gpl). Replace duplicated inference/preprocessing only if present. Risk: recognition accuracy, voice quality, first-audio latency, interruption, mouth timing and voice licenses. Preserve leases and sentence gates.

## 3. Port before delete is necessary, insufficient

Passing old and new implementations can preserve the same bug. Define intended behavior independently; include deliberate failures, adversarial inputs and a representative workload.

- **R1/R2:** test all supported chat/coding wires, streaming and nonstreaming, omitted/null/zero/negative/oversized/conflicting controls, minor off-mode and answer headroom. Establish precedence explicitly. Equal seeds do not guarantee identical GPU outputs; inspect effective controls and paired quality distributions.
- **R3/R5:** test in-flight cancellation, busy release, simultaneous loads, child/router crashes, failed downloads, restart storms and governor revocation under media pressure. Measure total process-tree memory and recovery, not merely `is_sleeping`.
- **R4/cache/memory:** test changed facts, deleted memories, access revocation, person switching and temporary sessions. Reuse percentage alone is not correctness.
- **R7/R8/R14:** inject runner failures; prove resume never reuses stale configuration results. Include both judge orders, held-out families, hidden coding tests and all-attempts completion rates. Five matching diffs or twenty prompts are screening evidence only.

Require a rehearsed switchback to pinned old binaries, configuration and compatible state, with cache purge/rebuild where needed. Never restore deleted private content. Keep fallback through at least one representative release cycle, including cold starts and concurrency, then remove it in a separate commit after acceptance. Do not retain known-broken clamps as the fallback. Set a removal owner and criterion so rollback code does not become permanent duplication.

## 4. Order and changes to my top ten

1. **Ranks 1 and 3:** R4 observation, then partial R1/R2 with effective-request and output-headroom proofs. Default substitution is not authorization to delete ceilings.
2. **Rank 2:** R7 minimal Inspect adoption immediately afterward; retire runner plumbing once Home replay and intentional failures survive.
3. **Ranks 4 and 6:** repair coding/window reliability, then R14 and one harness crossover. Freeze permissions, inputs and hidden tests; measure accepted complete changes per hour.
4. **Rank 5:** test evidence survival and extractor replacement before outsourcing research orchestration.
5. **Rank 7:** sampling experiments precede stock-weight experiments; stock coding remains an owner decision.
6. **Ranks 8 and 9:** cache diagnostics, retrieval/scorer checks, then R3. R5 waits for evidence that lifecycle duplication is costly and governor cooperation works.
7. **Rank 10:** fixed thinking before boosting. GEPA follows reliable labels; R12 transport is an independent bounded pilot. R13 and speech migration wait for diagnosed benefit.

Each retirement gets contract tests, failure/recovery tests and fresh confirmation. One-hour probes qualify a candidate for evaluation, not deletion.

## 5. Owner constraints

Identical abliterated weights do not ensure identical behavior: templates, reasoning modes, samplers and middleware can change refusals and tool use. Pin all of them; test benign adult requests and complete answers, not ten refusal probes alone.

Judge speed by cold/warm useful-answer latency, p95 under contention, recovery and total household occupancy. Preserve offline operation, explicit egress control and no automatic artifact substitution.

Rule 6a applies even to local traces: exclude text, URLs, identifiers and hashes prohibited by the supplied rules. Test telemetry-disabled behavior. Household identity, overrides, minor/shared-surface gates, spoken-output checks, tool permissions and governor authority remain ours. Changes requiring a rule amendment stop for the owner.

## 6. Needs checking

Pinned Splash sampling defaults and budget precedence; the off-mode workaround's cited measurement concerns llama-server, not Splash; exact R5 deletions; actual download/speech duplicates; router vision presets; cancellation and state rollback; Inspect metric preservation; Bun tracing support; cache erasure; dependency and voice licenses.

The pinned Splash documentation URL was inaccessible. Current-main features therefore remain V, not pinned or measured. EP's secondary incident and product-momentum claims are not sufficient retirement evidence.

