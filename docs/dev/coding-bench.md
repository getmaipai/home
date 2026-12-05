# Coding bench

One command runs the fixed coding set on the current setup, grades every result on a pristine tree, compares with the last stored run and flags regressions. Use it after any change to the coding model, its serving settings or the pi-lane harness.

```
python3 backend/scripts/bench/coding_bench.py run
```

Exit code: `0` all pass lines met, `1` at least one regression against the last run, `3` a pass line not met. A run writes `data-scratch/coding-bench/<run-id>/results.json` and `report.md` (a table per set, then the comparison).

## The fixed set

`backend/scripts/bench/coding-bench/sets.json` lists three sets. Each task is a real change from Home or Stack history, or a SWE-bench Multilingual issue.

| Set | Tasks | Pass line | Source |
|---|---:|---:|---|
| `hard8` | 8 | 6 | `tasks/hard8/<id>/` (`brief.md`, `task.json`) |
| `round1` | 5 | 4 | `tasks/round1/<id>/` |
| `swe_nt` | 14 | 8 | an external swe-dir (below) |

The `swe_nt` line is the baseline count of the 27B tier on those 14 ids (8 resolved, 6 not), so it flags any drop.

## What a run does

1. Builds the red tree for each task: the parent commit's source plus only the commit's test files, dependencies installed (`bun install`), one git commit. Needs the commit in your clone. Stack tasks need `--stack-repo` (or `MAIPAI_STACK_REPO`); without it they are marked `skipped`.
2. Runs `pi-lane run` on a copy of that tree, with `PI_LANE_MODEL` set and the fallback off.
3. Checks the served model. The receipt must show the expected model (`--expect-model`, default `27b`). Otherwise the task is `invalid`, never a failure.
4. Grades on a pristine tree: a fresh clone of the untouched red tree, plus only the model's patch. Test files, lockfiles and install artifacts are dropped from the patch. The acceptance command decides.
5. Compares with the newest earlier run in the output folder (or `--baseline file.json`). A regression is a valid pass that is now a valid fail. Invalid and skipped tasks are listed as not comparable and never counted.

A set counts as met only when every task ran validly and passes reach the line.

## Useful flags

| Flag | Meaning |
|---|---|
| `--sets hard8,round1,swe_nt` | Which sets (default all). |
| `--tasks id,id` | Only these tasks. |
| `--model`, `--expect-model` | Lane model name and the text the served model name must contain. |
| `--pi-lane`, `--runs-dir` | Lane command and receipt folder (`PI_LANE_RUNS`). |
| `--arm-status FILE` | Engine arm script. When present, the runner claims, gates and ends each task so shared engine users see a running arm. Skipped when absent. |
| `--swe-dir`, `MAIPAI_SWE_DIR` | SWE-bench folder: `trees/<id>/{brief.md,meta.json,repo}` and `grade.py <id> --tree PATH` (exit 0 resolved, 2 harness error). It needs the `container` tool. Without it the `swe_nt` tasks are skipped. |
| `--dry-run`, `--keep-trees` | List what would run; keep the work trees. |

## Process guards

Every command the runner starts (installs, the acceptance command, the grader, the lane itself) runs in its own process group with a wall limit and a resident-memory limit (`BENCH_RSS_GB`, default 4 GB for the group). The group is killed when the command ends, so nothing is left with parent pid 1. When a task ends, any process started since the task began whose working folder is inside the task tree is killed (`orphans_swept` in the result). Before every task the runner waits (up to an hour, then goes on and records `ready_timeout`) until macOS memory pressure is normal, at least `--min-free-gb` (default 40, `BENCH_MIN_FREE_GB`) is free, and `--health-url` (for example the Stack `/healthz`, `BENCH_HEALTH_URL`) answers 200. Each result records `loadavg`, `free_gb` and `pressure`. A run can be stopped at any point: results are written after every task, and starting again with the same `--tag` resumes.

## Test

`python3 backend/scripts/bench/test_coding_bench.py` uses a fake lane and a throwaway repo: pristine grading, regression flag, served-model gate, test edits dropped, an infinite-memory command killed, an orphan swept, and a check that the shipped manifest is complete.

## If a task shows invalid

The `Note` column says why: wrong served model (the coding slot was swapped, rerun when it is back), a lane refusal or blocked environment (fix the setup), or a patch that did not apply. Rerun only the task with `--tasks`.
