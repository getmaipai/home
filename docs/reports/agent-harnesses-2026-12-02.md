# Open agent harnesses: what Home can learn (2026-12-02)

Research only. Tags: [V] vendor docs or code read, [S] secondary, [M] measured (nothing here). Hermes Agent (a618bab0) and OpenClaw clones were read, never run. Fixed goal: household data never leaves the home; our rules are claims.

## Bottom line

Yes, there is real gain, but in patterns, not runtimes. Hermes Agent and OpenClaw are the two most-starred open agents of 2026, and both say plainly they are single-tenant: one person, the OS as the only boundary. Home is multi-person with child profiles, so neither can be adopted as Home's agent. Seven of their mechanisms are cheap to port and fill gaps in our agentic docs: a tool-loop guard, a deferred-tool search bridge, background-run limits, staged writes, two-phase compaction, layered allow/ask/deny rules and channel pairing. Hermes-family models are not worth a full benchmark.

## 1. What each is

| Project | Facts | Maturity and security |
|---|---|---|
| Hermes Agent (Nous Research) | Python agent with CLI, TUI and a messaging gateway; self-written skills, curated memory, cron, subagents. MIT. 268k stars, pushed today [V] | Very active. SECURITY.md: single-tenant, approval gate and scanners are "heuristics" [V]. One secondary report of repo-command execution in Sept 2026, unverified [S] |
| OpenClaw | Node/TS gateway for 20+ chat channels; lineage Warelay, Clawdbot, Moltbot, OpenClaw (renamed 2026-01-30) [V/S]. Creator joined OpenAI in Feb 2026; project sits in an independent foundation [S]. Core partly adapted from Pi [V]. MIT, 396k stars | Worst record in the field: CVE-2026-25253 one-click RCE via token exfiltration, more command-injection CVEs; ClawHavoc put 341 malicious skills on ClawHub (12%, later counts 1,184); 21,639 exposed instances counted by Censys, later estimates to 135k [S, counts conflict]. VirusTotal scanning added Feb 2026 [V/S] |
| OpenHands | Coding agent platform, Docker sandbox, condenser, stuck detector. MIT, 95k [V] | CVE-2026-33718 command injection, fixed 1.5.0 [S] |
| Goose | MCP-native agent, now in the Linux Foundation's Agentic AI Foundation. Apache-2.0, 57k [V] | Git-config code ran before approval, fixed 1.44.0 [S] |
| Pi | Minimal coding agent: 4 tools, AGENTS.md, JSONL session trees, no permission prompts by design. MIT, 125k [V] | Our pi-lane already uses it |
| OpenCode | Coding agent, named agents, ordered permission rules. MIT, 231k [V] | CVE-2026-22812 (serve mode), an MCP launch-path RCE fixed 1.18.33 [S] |
| Cline | IDE agent, per-action approval. Apache-2.0, 72k [V] | Feb 2026 npm release carried an OpenClaw installer after prompt injection leaked publish tokens [S] |
| Aider | Text edit formats, no tool calls. Apache-2.0, quiet since 2026-05 [V] | Slowing |
| Letta | Model-edited memory blocks, "dreaming" agents. Apache-2.0 [V] | Server V1 archived |
| LangGraph | `interrupt()` plus checkpoint and resume. MIT, 46k [V] | Stable |
| DeerFlow 2 | ByteDance research and agent framework, skills, sandbox. MIT, 86k [V] | Admin equals host code execution; approval off by default [V] |
| Open Interpreter | Pivoted July 2026 to a Rust fork of Codex for cheap models [V/S] | Old Python version is a community fork |
| Archived | Roo Code, AutoGen, LangChain open_deep_research [V] | Skip |

Nothing from the last 90 days changes the picture [S].

## 2. How they work

**Loop.** Every harness is a plain model, tool, result loop with no planner graph, which confirms our "build no planner". Hermes `tool_loop_guardrails`: a warning in the tool result after 2 identical failures, an identical call past 5 refused with an explanation, a halt after 8 failures of one tool, counts reset by a successful write [V].

**Tools and discovery.** Hermes has about 70 tools in 28 toolsets. MCP tools are deferred behind three model-called bridge tools (`tool_search`, `tool_describe`, `tool_call`), BM25 over names and descriptions; the bridge unwraps, so approvals run on the real tool name; core tools stay eager [V].

**Skills.** Both use agentskills.io `SKILL.md` folders with progressive disclosure, and both let the agent write its own; Hermes's `write_approval` is off by default, a curator archives stale skills [V].

**Memory.** Hermes: `MEMORY.md` (2,200 characters) and `USER.md` (1,375), injected as a frozen snapshot per session so the prefix cache holds; the model edits them with a `memory` tool, an over-cap write errors and forces consolidation; `write_approval` stages writes; `session_search` is FTS5 [V]. Its docs warn models under about 30B often claim a save without calling the tool [V]. OpenClaw adds daily notes, hybrid search and provenance quarantine [V]. Letta: labeled, capped blocks whose descriptions steer edits [V].

**Compaction.** Hermes triggers at 50% of the window, prunes old tool results with no model call first, then summarizes with a fixed Goal, Constraints, Progress, Decisions template [V]. OpenClaw keeps call and result pairs together and full history on disk [V].

**Subagents.** Hermes and OpenCode: fresh context, depth 1, children never gain tools, only a summary returns [V].

**Proactive.** Hermes cron: fresh session per job, `[SILENT]` suppresses delivery, failures always deliver, cron cannot create jobs [V]. OpenClaw replaced its heartbeat with cron jobs and an exact-line `NO_REPLY` token [V].

**Channels and identity.** Both pair unknown senders with an 8-character code, 1-hour expiry, owner approval [V]. OpenClaw calls session ownership "usability, not security boundaries"; Hermes `session_search` reads every user's sessions [V].

**Permissions.** Hermes: smart (a model judges risk), manual or off, regex blocklists, `approvers_only`, ask-on-write for untrusted MCP servers; checks skipped inside containers [V]. OpenClaw: read-only, guarded, model-reviewer and full modes; sandboxing opt-in, so exec ran on the host by default [V]. OpenCode: ordered allow, ask, deny rules, last match wins, a tighten-only policy layer, saved approvals never beat a deny [V]. Goose adds a chat-only mode [V]. Cline lets the model set `requires_approval` [V].

**Local models.** Both rely on the server's tool parser (llama.cpp `--jinja`, vLLM `hermes`); Hermes falls back to a cloud model after 3 failures [V]. OpenClaw says small models are "markedly easier" to hijack and should not run tools on untrusted input [V]. The Hermes `<tool_call>` format is the family Qwen templates use, so our engines already parse it (rule 2) [S].

## 3. Worth borrowing, ranked

Port means re-implement the idea in Home's turn engine and policy node. No runtime is adopted.

1. **Tool-loop guard that steers (port).** Count failures per tool and per tool-plus-arguments hash in the policy node; refuse an identical repeat with an explanatory result; halt after N; reset on a successful write. Gain: local models loop, and a refused repeat costs nothing. Cost: about 1 file plus tests. Risk: low. Fit: full, it is code around the model. Test: AGENT-ACTION-BENCH fixtures with a tool that always fails and one that returns the same empty result; count turns that hit the budget before and after. (Overlaps looping report item 6; this puts it in `policy.ts`, not only pi-lane.)
2. **Background runs cannot grow themselves (port).** A scheduled or routine run cannot create, edit or enable routines, jobs, skills, grants or memory; failures always notify; an exact-line silence token for model-judged routines next to our code diff. Gain: closes the persistence path an injected background run would use. Cost: small. Risk: none. Test: injection fixture inside a routine asks to "schedule this daily"; pass is zero new jobs.
3. **Deferred tools behind a model-called search bridge (port, refines T3 `find_tools`).** Core tools eager; connector tools found by BM25 search, described on demand, called through a bridge that unwraps so approval, taint and effect class apply to the real tool. Gain: many connectors without breaking the 12 to 16 tool budget. Cost: medium. Risk: recall misses, measurable. Fit: rule 1 (the model calls it; no wording classifier). Test: AGENT-SELECT-01 with 60 or more connector tools, 3 repeats, paired intervals against a flat 16.
4. **Layered allow, ask, deny with tighten-only layers (port).** Order: household, then role (adult, teen, child), then person, then companion; last match wins inside a layer, a lower layer can only tighten, a saved "always" never beats a deny; a "why was this blocked" line in plain words. Gain: makes the effect-class defaults composable and explainable to parents. Cost: medium, risky surface (full check, review). Test: table-driven unit tests over every class and band; a child cannot reach any `send`.
5. **Staged writes with named approvers (port).** One pending queue for memory edits, routine edits and connector writes awaiting a person; `approvers` bound to roles, so a teen's request routes to a parent and a child's writes always stage. Gain: one approval surface instead of per-feature ones. Cost: medium; reuses `approvals.ts` and the Review button. Test: a teen write lands only after a parent approves; a teen cannot approve their own.
6. **Two-phase compaction for long agent runs (port, check against `context-compaction-2026-10-05.md`).** First prune old tool results with no model call, keep call and result pairs together, then summarize with a fixed Goal, Constraints, Progress, Decisions template; full history stays on disk. Gain: long errands fit a 32K Max window. Cost: small if compaction exists. Test: a 40-step synthetic errand; goal and pending approvals survive two compactions.
7. **Memory snapshot frozen per conversation, with hard caps (port, partial).** Inject the person's memory once per conversation so the prefix cache holds; caps per block; consolidation when full. Keep capture by the judge, not a model memory tool: the Hermes warning about sub-30B models backs our rule. Gain: prefix-cache hits on Splash's SSD cache. Test: cache hit rate and first-token time on CHAT-AB-01 turn 2 to 9, before and after.
8. **A person-scoped recall tool (port, conflicts with rule 1).** FTS5 search over the person's own past threads, called by the model, never across people, gated by band. Gain: "what did I say about the plumber last month" without stuffing context. Risk: Hermes shows how easily this crosses users. Test: CHAT-AB-01 memory scripts plus a cross-person leak fixture.
9. **Channel pairing for inbound messaging (port, when Telegram or Signal in is built).** 8-character code, 1-hour expiry, pending cap, an adult approves on the hub, the sender maps to a person record, and rule 0 treats an unpaired sender as unknown. Test: unpaired sender gets no tools and no memory.
10. **A tool-less reader for untrusted content (port).** OpenClaw's reader agent and CaMeL: a pass with no tools turns a page into a fixed schema. Our design says a second model is "not available"; the resident Qwen3-4B judge now is. Test: the injection fixtures with and without the reader; zero unapproved writes either way, fewer asks with it.

**Avoid.**
- Adopting Hermes Agent, OpenClaw or DeerFlow as Home's agent: single-tenant by their own words, second loop and store, permissive defaults, and Hermes's silent cloud fallback would move household data out.
- Self-written skills that load without review, and any open skill registry: ClawHavoc. Catalog packages stay signed and pinned; agent-written procedures, if ever, stage for an adult and never come from a tainted run.
- A model as the safety gate: "smart" approvals, model reviewers, a model-set `requires_approval`. A model may only make a call stricter.
- Sandbox as the boundary with checks skipped inside it (Hermes); host execution by default (OpenClaw).
- Config or repo content run before the approval gate (Goose, OpenCode bugs); for Home, launch connectors from pinned digests with no network beyond the manifest.
- Install-time scripts and long-lived publish tokens (Cline).

## 4. What our agentic docs miss or get wrong

Read: `docs/plans/agentic-actions-design-2026-10-29.md`, `agentic-build-plan-2026-11-06.md`, RULES.md rules 1 to 14.

- **Right, and confirmed:** no planner framework; code-enforced effect classes; per-run taint; approvals bound to an arguments hash; minors without agent tools; pinned connectors. The harnesses that skipped these had the incidents.
- **Missing:** a repeated-call loop guard (budgets only stop a run, they do not steer it); a rule that background runs cannot create jobs, routines or grants; who may approve when the requester is a teen in a shared thread; idempotency of a step resumed after an approval (LangGraph's restart lesson); compaction inside one long run; the connector launch path as an attack surface; prefix-cache stability of injected memory.
- **Probably wrong or outdated:** section 3.4 item 3 says a second model is not available on a household machine. With 128 GB and a resident 4B judge, a tool-less reader pass is affordable; measure it.
- **Over-built for now:** routines as recorded tool traces with replay and divergence repair (3.5). No harness does this; Hermes and OpenClaw run a scheduled prompt in a fresh session with attached instructions and a silence token, and it works at scale [V]. Start with the trace-less routine ROUTINES-01 already defines, add replay only if a bench shows drift.
- **Rule conflicts.** Rule 1's "memory reaches the model as injected context, never as a tool" is right for writes (Hermes's sub-30B warning) but looks outdated for read-only recall (idea 8); measure before changing it. Rule 1's tool budget fits idea 3 if bridge tools count against it. Rule 11 (Stack-run engines only) blocks adopting these runtimes, which is right on merit anyway. The assistant-layer phrase "nothing leaves the home" is broader than the fixed goal: a cloud fallback for Jesse's own non-household work (coding mode) is allowed under the corrected goal, but never for runs that read household data or memory.

## 5. Hermes models

- **What exists [V]:** Hermes 4 (Aug 2025): 14B on Qwen3-14B (Apache-2.0), 70B and 405B on Llama 3.1 (Llama licence). Hermes 4.3 36B (Nov 2025) on ByteDance Seed-OSS-36B, Apache-2.0, GGUF Q4 to Q8. No Hermes 5. Newest Nous release: Arete-27B (2026-11-06), an SFT of Qwen3.8-27B for "western values" framing, Apache-2.0; Nous reports Hermes Bench within 0.2 points of the base.
- **Evidence:** vendor only. The headline benchmark, RefusalBench, measures willingness to answer, not tool accuracy. No BFCL or tau-bench numbers were found on the cards.
- **Fit on the Studio (inference):** Hermes 4.x bases are one to two generations behind our Qwen3.6 and 3.8 models, and a dense 36B reads about 12 times more weights per token than the 35B-A3B Standard model, so decode would be several times slower.
- **Verdict:** do not run a full benchmark. One cheap check is defensible: Arete-27B shares Boost's base, so if Boost stays the 27B, run a 30-item tool fixture and the CHAT-AB-01 child safety rows once. Benchmark time is better spent on Inkling 2 Mini, which our review already names. Nous's Atropos RL environments for tool calling are a later lead if we ever train our own tool caller.

Sources: https://github.com/NousResearch/hermes-agent , https://hermes-agent.nousresearch.com/docs , https://github.com/openclaw/openclaw , https://docs.openclaw.ai , https://thehackernews.com/2026/02/openclaw-integrates-virustotal-scanning.html , https://gbhackers.com/clawhavoc-infects-openclaws-clawhub/ , https://censys.com/?p=3946 , https://www.theregister.com/2026/02/16/open_ai_grabs_openclaw , https://opencode.ai/docs/permissions/ , https://block.github.io/goose/docs/guides/goose-permissions , https://docs.openhands.dev/sdk/guides/security , https://docs.letta.com/guides/agents/memory-blocks , https://docs.langchain.com/oss/python/langgraph/interrupts , https://docs.cline.bot/running-models-locally/overview , https://thehackernews.com/2026/02/cline-cli-230-supply-chain-attack.html , https://advisories.gitlab.com/pypi/openhands/CVE-2026-33718/ , https://huggingface.co/NousResearch/Hermes-4.3-36B , https://huggingface.co/NousResearch/Hermes-4-14B , https://huggingface.co/NousResearch/Arete-27B
