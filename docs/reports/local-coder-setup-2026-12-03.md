# Local coder target setup and tuning results (2026-12-03)

Model: the Max coder (Flash Next 177B) through Pi and the pi-lane runner. Research behind it: `data-scratch/local-model/setup-research-2026-12-03.md`
(sampling, thinking, edit format, cache) and `docs/reports/efficiency-tools-2026-12-03.md` (tools). Sampling and edit format are not levers
here: the Stack pins sampling (`client_sampling` is off) and Pi fixes its edit tools.

## Tuning table (three slow tasks h03, h04, h06; one run per arm; every arm passed the acceptance test)

| Arm | Pass | Steps | Wall time | Tokens | Notes |
|---|---|---|---|---|---|
| Before (no guards) | 3/3 | 187 | 4,355 s | 7.36M | one hung `bun test` took 1,500 s of h04 |
| A: whole-suite guard and 300 s clamp, rtk on | 3/3 | 189 | 1,157 s | 6.96M | 3.8x faster wall time, same steps |
| B: A plus thinking medium | 3/3 | 145 | 1,155 s | 4.88M | h03 and h04 overlapped a ship, so their times are excluded; steps and tokens stand; one PI-CRASH flag |
| C: A with rtk off | 3/3 (1 REVIEW) | 155 | 1,065 s | 6.31M | no worse than rtk on at this size |
| D: A plus context-kit | 3/3 (2 REVIEW) | 200 | 1,371 s | 7.76M | no gain; more audit REVIEW |

Reading: n is 3 tasks, one run each, so pass rate cannot separate the arms. What the numbers do show: the guard is the clear win (the 5x time variance
was hung whole-suite test commands, not model speed); thinking medium cuts steps and tokens by about a quarter to a third and was confirmed on
the five round-1 tasks (`bigthink1` against `bigmax3`: same 5 of 5, steps 557 to 421, wall time 3,811 s to 2,697 s, tokens 27.7M to 23.7M); rtk on or off is a wash at this size (rtk saves 69% of tool-output tokens measured on
33 runs, kept for headroom on large tasks); context-kit adds nothing and is not adopted.

## Target setup (defaults)

| Setting | Value | Where it is enforced |
|---|---|---|
| Whole-suite `bun test` | refused; run the acceptance command or named test files | pi-lane hook, `hooks.test.mjs` |
| Per-command timeout | clamp every bash call to 300 s | pi-lane hook, `hooks.test.mjs` |
| Context cap | 120,000 (`DEFAULT_MAX_CONTEXT`, also Pi's window) | one constant, `tests/env_allowlist_test.py` |
| Warm-up | waits up to 600 s for a restarting hub; refusal says ENV | `PI_LANE_WARMUP_WAIT`, scenario test |
| Ship overlap | flag SHIP-OVERLAP; FAILED, HUNG or TIMEOUT becomes ENV | `shipwin.py`, `tests/shipwin_test.py` |
| Sandbox | secrets unreadable, Stack and Home admin ports blocked, env allowlist | `tests/sandbox_test.py`, `tests/env_allowlist_test.py` |
| Telemetry off | rtk, Bun | `tests/phone_home_test.py` |
| rtk | on | default extension |
| Thinking | medium (`DEFAULT_THINKING`; `PI_LANE_THINKING=off` turns it off) | `tests/env_allowlist_test.py`; confirmed on round 1: steps 557 to 421, wall time 3,811 s to 2,697 s, tokens 27.7M to 23.7M, 5/5 both |
| Edit tools, sampling | Pi and Stack defaults | not ours to change |

Product (settings-driven, no household details; fresh-install parity): the Code app's agent gets the same per-command time cap and a whole-suite
guard (home#789), a context limit that follows `stack.engines.coding.context_length` (home#787), split-the-task advice at the measured size
(home#788), the telemetry switches on any bundled tool (register 36), and the sandbox findings (stack#16 to #18, home#802, #803).
