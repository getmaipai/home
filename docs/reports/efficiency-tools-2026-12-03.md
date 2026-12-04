# Efficiency tools for the local coder and the product coding mode (2026-12-03)

Status: research only, from web search; licence and phone-home fields marked unknown were not checked in code. Nothing here is trialed yet. Trial order and results are added below as they run.

Scope rule (2026-12-03): Pi stays the harness. Aider, OpenCode, Cline, Goose, Hermes and other full agents are sources of ideas only (repo map approach, edit formats); they are never a replacement or a dependency and are not audited or trialed. Only components that plug into Pi (extensions, MCP servers, standalone CLIs, config changes) are trial candidates, and none is trialed while its licence or phone-home field says unknown.



Tags: [measured] numbers in a benchmark, [vendor] official docs or README, [secondary] blog or forum. Phone-home "unknown" means I found no statement.

| # | Tool | Saves | Licence | Phones home | Pi support | Cost | Verdict | Evidence |
|---|---|---|---|---|---|---|---|---|
| 1 | rtk (rtk-ai/rtk) | bash output tokens, claims up to 90% | Apache-2.0 (forks say MIT) | no sign; local tracking only | none native; wrap commands (already used) | in use | adopt | [vendor] https://raw.githubusercontent.com/rtk-ai/rtk/HEAD/README.md |
| 2 | Aider repo map (tree-sitter + PageRank) | orientation reads | Apache-2.0 | no (needs checking if embedded) | none; port as extension | medium | trial | [vendor] https://aider.chat/docs/repomap.html |
| 2 | supi-code-intelligence (repo map + LSP actions) | exploration steps | unknown | unknown | native Pi package | low | trial | [secondary] https://pi.dev/packages/@mrclrchtr/supi-code-intelligence |
| 2 | pi-diet-lsp (on-demand definition, references, diagnostics) | grep rounds, tsc runs | unknown | unknown | native Pi package | low | trial | [secondary] https://pi.dev/packages?page=75 |
| 2 | ast-grep | structural search and rewrite | MIT | unknown | none; CLI via bash | low | adopt | [vendor] https://ast-grep.github.io |
| 2 | universal-ctags | symbol index | GPL-2.0 | no (local CLI) | none | low | skip (LSP covers it) | [vendor] https://ctags.io |
| 3 | ripgrep, fd | search wall time | MIT/Unlicense; MIT/Apache | no | Pi uses them by default or via bash | none | adopt | [vendor] https://github.com/BurntSushi/ripgrep |
| 3 | grepai / osgrep / claude-context-local (local embeddings) | claims 95-97% fewer input tokens | unknown | embedder can be local (Ollama, onnx) | MCP only | medium: index, models | skip until A/B on our repo | [vendor] self-reported, https://docsearch.algolia.com/mcp/docs/repo/yoanbernabeu/grepai |
| 4 | hashline edits (pi-linehash-edit) | failed edits | unknown | unknown | native Pi package | low | trial | [measured] 6.7% to 68.3% on a weak model, single-author; replication found TypeScript neutral: https://dev.to/nwyin/hashline-vs-replace-does-the-edit-format-matter-15n2 |
| 4 | apply-patch / search-replace formats | failed edits | n/a (format) | n/a | Pi built-in edit is search-replace | none | adopt (already) | [secondary] same link |
| 5 | bun test --changed[=ref] (Bun 1.3.13+) | test wall time, import-graph filter | MIT | no | none; call in test command | none | adopt | [vendor] https://bun.sh/blog/bun-v1.3.13 |
| 6 | tsgo (TypeScript 7 native) | type-check time, ~10x | Apache-2.0 | no | none; swap command | low | adopt | [measured] 77.8s to 7.5s on VS Code: https://devblogs.microsoft.com/typescript/announcing-typescript-native-previews/ |
| 6 | oxlint | lint time, 2.4-3.3x faster than biome | MIT | no | none | low | trial | [measured] https://oxc.rs/docs/guide/benchmarks |
| 6 | biome | format and lint, more rules | MIT | no | none | low | skip if oxlint used | [secondary] https://peterbe.com/plog/benchmarking-oxlint-vs-biome |
| 7 | llama-server prefix cache (default), --cache-ram, one slot, slot save/restore | prefill per step | MIT | no | server flag; Pi sends stable prefix | low | adopt | [vendor] https://github.com/ggml-org/llama.cpp/discussions/13606 |
| 7 | pi-reasoning-zip slot pinning notes | keeps KV warm | unknown | unknown | Pi package | low | trial | [secondary] https://cdn.jsdelivr.net/npm/pi-reasoning-zip@0.7.1/docs/llama-cpp-slot-pinning.md |
| 8 | AGENTS.md plus Pi compaction packages (pi-safe-compact, auto-compact) | context growth | unknown | unknown | native | low | trial | [secondary] https://pi.dev/packages?name=context&page=8 |
| 9 | pi-subagents (@kky42, nicobailon) | main-context size, parallel reads | unknown | unknown | native Pi package | medium | trial for read-only scouts | [secondary] https://pi.dev/packages/@kky42/pi-subagents |
| 10 | llama.cpp MTP / draft speculative decoding | decode speed | MIT | no | server flag | low | trial | [measured] Qwen3.8-27B 41.6 to 66.4 tok/s at draft-n-max 2, not bit-exact: https://github.com/sudoingX/qwen38-mtp |
| 11 | serena (LSP over MCP) | symbol-level reads and edits | MIT (check current) | no telemetry statement found; local dashboard | MCP extension (pi-mcp-extension) | medium | trial after pi-diet-lsp | [vendor] https://github.com/oraios/serena |
| 11 | context7 | library doc fetch | MIT client | yes, hosted API by design | MCP | low | skip (breaks local-only) | [vendor] https://github.com/upstash/context7 |
| 12 | git worktrees via wt.sh | isolation | n/a | no | none | in use | adopt | [vendor] repo AGENTS.md |

## Notes
- Pi core is MIT and extensions are TypeScript modules in `~/.pi/agent/extensions` or `.pi/extensions`; packages install with `pi install npm:<name>` and MCP comes from a package such as pi-mcp-extension (https://pi.dev/docs/latest/extensions). Packages run code: read each before installing.
- Biggest measured wins are mechanical: tsgo (~10x), `bun test --changed`, and MTP (+60% decode on a 27B). Hashline gains are real for weak models but contested for TypeScript.
- Speculative decoding speeds only decode; prefill-heavy agent loops gain less, so keep prefixes stable and use one slot.
- Embedding search token claims are all self-reported; run an A/B on our repo first.
- Qwen3-Coder-specific MTP numbers were not found; the 27B figures are the nearest.

## Top 5 to trial first
1. tsgo for the type-check step: install `@typescript/native-preview`, set `--test`/check commands in pi-lane to `tsgo --noEmit`.
2. `bun test --changed=main`: put it in the pi-lane `--test` command for scoped runs.
3. MTP speculative decoding: add `--spec-draft-n-max 2` (MTP draft) to the Max model's llama-server flags; no Pi change.
4. pi-diet-lsp (or supi-code-intelligence): `pi install npm:pi-diet-lsp`, review source first.
5. pi-linehash-edit: `pi install npm:pi-linehash-edit`, A/B against built-in edit on 10 briefs.
