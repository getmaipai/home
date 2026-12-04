# Fresh-install parity (2026-12-03)

Test: if the Mac Studio were wiped and Home and Stack installed fresh from GitHub, would every fix and optimization from the local model program still be there? Check it with `bash scripts/install-parity.sh` (read-only; lists every Stack setting whose value in effect differs from its code default, and engines behind the catalog). Household choices go in `scripts/install-parity.allow`; anything else printed is a gap.

## Parity list

| Fix or optimization | Proof on a clean install | Status |
|---|---|---|
| Replay cache and its invalidation | Committed Home code (`c28b88e7e`, on GitHub main) | Present |
| Settings canary | `scripts/verify.sh canary`, committed (`3c8f8c05e`) | Present |
| Two test fixes | Committed tests on main | Present |
| Chat and coding sampling and thinking pins | Stack code and settings defaults (`stack.engines.coding.thinking_budget_ceiling` default 2000); the canary proves they reach the engine | Present (A/B results still open) |
| Splash engines: coding 1.7.0, chat 1.7.5 | `backend/src/rows/engineCatalog.json` lists both tags with checksums; the live Studio runs exactly those (current = newest) | Present in the catalog. Not proven by a real clean install: an existing install needs the install step plus a "current" switch, which a clean install should do itself; verify on a spare machine |
| Max chat window | Default 32,768 in the Stack settings; the live Studio runs 131,072 set by hand | **GAP.** The live value is not a default. Closes with the window test (home#791): set the default from measured memory and speed, or document why 32,768 stays |
| Chat model (which GGUF and quant) | Live chat model is `qwen3-6-35b-a3b-huihui-abliterated-q4-k-m`; the setting's default is empty and `tierCandidates.json` lists the 177B (IQ4_XS) as the recommended Standard model on a 128 GB computer | **GAP, owner decision.** A clean install may pick a different model than the Studio runs; which is the default on 128 GB is Jesse's call |
| Coding model (27B, Q4_K_M) | `partDefs.json`, `diskRoleRows.json` name `qwen3.8-27b-ud-q4-k-m`; the ladder may change the quant or window | Present; ladder results pending |
| Max coder model for the 177B (HF file, quant) | Catalog entry for `qwen3-8-flash-next-177b-huihui-abliterated-iq4-xs`; the PLE Q8_0 variant is not in the catalog | Present for IQ4_XS; PLE Q8_0 option is an open experiment |
| pi-lane `--max-context` 120,000 | Local git repo (`6cc904b`) and a homelab copy (`fda42e5`, not pushed); not in any MaiPai repo | **GAP.** pi-lane is a personal tool; the product port is home#787 to #791 |
| hard8 arm scripts and generator | `data-scratch/local-model/hard8/_tools/arms` (git-ignored) | **GAP.** Local only; the generator fix is register entry 32 |
| `wt.sh --task-dir` (W8) | `.github` worktree commit `1f3cf0d`, not landed | **GAP.** Land at a quiet moment |

## Gaps closed today

- pi-lane under version control (local repo and a homelab copy).
- `scripts/install-parity.sh` and its allow list, so this check is repeatable.

## Gaps still open

1. `stack.engines.coding.max_chat_context_length` live 131,072, default 32,768 (window test).
2. Chat model default versus the Studio's 35B (owner decision).
3. pi-lane remote push and product ports (home#787 to #791, stack#15).
4. hard8 tooling local-only; W8 unlanded.
5. A real clean install has not been run; engine install on a fresh machine is checked only by reading the catalog.
