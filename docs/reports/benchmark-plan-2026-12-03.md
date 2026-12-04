# Industry benchmark plan for the local coder (2026-12-03)

Goal: numbers a coworker can compare with published results, next to our private-repo results. Facts are checked in
`data-scratch/local-model/benchmarks-verified-2026-12-03.md` (tags: vendor, measured, secondary). Rules: Pi is the harness; nothing
from Aider is installed, run or depended on, and no number is called an Aider result; zero phone-home for the agent (harness
downloads are fine, the agent sandbox reaches only the model gateway and what a task needs); other sessions ship only in the windows
the arm status file allows (register 40); a run that overlapped a ship is ENV and excluded from speed.

## Order, cheapest first

| Rung | Tasks | Needs | Contamination | Status |
|---|---|---|---|---|
| 1. Exercism exercises (our harness) | fixed list of 24 practice exercises, 12 TypeScript and 12 Python | open track repos (JS, TS, Python are MIT; go and rust licences unconfirmed, so skipped), jest or `bun test`, pytest; no container | high (public solutions for years); regression use only | next |
| 2. SWE-bench Multilingual, JS/TS slice | 43 | a container runtime | moderate | blocked on containers |
| 3. Terminal-Bench 2.0 | 89 | Harbor plus Docker with Compose, or a cloud sandbox | low | blocked on containers |
| 4. SWE-bench Verified, stratified 50 | 50 | `swebench` harness, x86 images (arm64 experimental), 120 GB | highest | blocked on containers |

Containers (updated 2026-12-03): PROVEN for SWE-bench Multilingual. Apple's `container` runs the prebuilt `swebench/sweb.eval.x86_64.*` amd64 images through Rosetta with no Docker; one task ran red then green with the gold patch ([swebench-container-proof-2026-12-03.md](swebench-container-proof-2026-12-03.md)); the plan uses a thin runner of our own (host worktree mounted, grading by one `container run` line and the dataset's own FAIL_TO_PASS and PASS_TO_PASS lists). Terminal-Bench still needs Harbor plus Docker Compose and stays blocked. Earlier note: Docker is not installed; Apple's `container` CLI (1.7.1) has no Docker socket or Compose, and neither harness is reported to
run on it. The settling test is one SWE-bench instance image run through `container` and the harness against a socket shim; Podman's
Docker-compatible socket is the likelier route. Rungs 2 to 4 wait for that test and for a decision on installing a runtime (a download,
reversible).

## Rung 1 design (our own harness, its own name)

- Source: exercism/typescript and exercism/python practice exercises with their own test files. The reference solution (`.meta`) is
  deleted from the scratch tree so the agent never sees it. Exercise text keeps its attribution.
- Per exercise: scratch worktree with the stub and tests, test command run by us (`bun test` jest-compatible for TypeScript after a
  one-exercise check; `python3 -m pytest` for Python), pass means every test passes. One attempt, then a second attempt with the failing
  output (reported separately, never merged).
- Arms through the same harness and task list: Max through pi-lane with the tuned setup; Luna through Codex; Sonnet through the API
  worker. Record pass rate, steps, wall time, tokens, flags (SHIP-OVERLAP, ENV).
- Report: a table beside the private hard8 and larger-task results, with the plain note that published leaderboards use their own
  harness, scaffold, attempt count and task set, so our numbers show relative standing under one harness, not a leaderboard score.

## Execution

1. This plan (done). 2. Build the Exercism task generator and check one exercise per language end to end. 3. Run the three arms after
the tuning arms finish. 4. Settle the container question with a one-image test; then rungs 2 to 4 in order. 5. Each rung ends with a
report section, a register entry for every failure class, and a permanent fix, per the register rule.
