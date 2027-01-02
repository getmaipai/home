# Process sheet: run these, do not read the scripts

The exact commands for one change, start to landed. Full design of the pipeline: [delivery-pipeline.md](delivery-pipeline.md). What each
script is for: [../../scripts/INDEX.md](../../scripts/INDEX.md). Where code lives: [module-map.md](module-map.md); recipes: [recipes.md](recipes.md).

## Traps first
- On the Studio, source `data-scratch/bin/https-git.env` of the main checkout before any git, `wt.sh`, tag or push command (SSH to GitHub hangs).
- Judge `check.sh` and `verify.sh` by the exit code and their last line only; the output is long.
- Never write a sleep loop. Wait with `bash scripts/land.sh wait` or `bash scripts/pipeline.sh wait <SHA|queue-empty|main-green|branch B>`.
- Commit by file name, never `git add -A`. Hooks run on commit and can reject it: read the one-line reason.
- Never preview on 3000 (the live hub) or 8787 (the main checkout). Never run `ship.sh` without Jesse's word in that turn.
- `main: red` in `pipeline.sh status` can be older than your change; check the culprit sha before assuming it is yours.

## 1. Start (6 to 8 s)
- `bash scripts/wt.sh start <name>` makes the worktree and branch; `bash scripts/wt.sh port` leases an 88xx port.
- `bash scripts/fresh-check.sh` prints one line. STALE (over 20 commits or 12 h behind main): start a new worktree.
- Two failures: a missing `scripts/wt.sh` means a stale checkout (fetch, fast-forward `main`, start again); "worktree lock held" means another gate runs in this tree, wait for it.

## 2. Edit and look
- Backend: `cd backend && bun test <file>`. Frontend: `cd frontend && bun test <file>`.
- A full suite (a whole test root, `shardTests`, a full gate) starts as `bash scripts/jobs/lease.sh run --slots suite:2 -- <command>`; a third run waits for a slot ([dev-jobs.md](dev-jobs.md)).
- A ready check before landing is the watcher's sharded run (`bun scripts/gate/shardTests.ts --dir frontend --root . --shards 4`, one process per shard, last line `shard: frontend: N pass, M fail`), never one `bun test` over the whole frontend: the single process stalls at random and fails a different slow test each run. Name any override of a ready check, and the test, in the commit message.
- UI: `bun run dev` from the worktree (`bash scripts/dev.sh url` prints links, `bun run dev:stop` stops it). Open it, sign in as Sage, screenshot desktop and phone width.
- One failure: a start refused because another session holds the dev checkout names the holder; retry when it is returned.

## 3. Check
- `bash scripts/test-changed.sh` runs only the tests that cover your changed files (a few seconds); `--list` shows them.
- `bash scripts/verify.sh code|ui|docs` is the one command: typecheck, changed-file tests, `check.sh --pre` (or `--docs`). Log: `data-scratch/runs/verify-<mode>.log`.
- A step that fails only on a problem already on main is skipped loudly if it is listed in `scripts/verify-known.txt` (the result says `KNOWN SKIP`); any other failure exits 1.
- Full gate `bash scripts/check.sh` takes the machine-wide lock and is for risky surfaces (auth, credentials, migrations, `RULES.md`, `check.sh`, `wt.sh`).
- Two failures: "settings registry stale against spec" means a key is missing from the pinned spec (list it in `scripts/settings-ahead-of-spec.json` or pin the new tag); a code-map or scripts-index drift means run `python3 scripts/code-map.py` or `python3 scripts/make-scripts-index.py` and commit the file.

## 4. Commit and land
- `git add <files>` then `git commit`. Name the verify mode and the backlog item in the message.
- `bash scripts/land.sh --done ITEM-01` pushes to the lander's queue and waits for the verdict; it prints `landed-sha`. `--detach` then `land.sh wait` runs it in the background.
- The lander rebases, runs the generators, the 15 s static check and (safety surface) the T2 tests, then moves main; GitHub gets it from the next backup batch.
- Two failures: a rebase conflict bounces with the files named (rebase in your worktree, land again); "lander is not running" (exit 3) means `bash scripts/pipeline.sh start`.

## 5. After landing
- `bash scripts/where.sh [sha]` says whether the change is local, on GitHub main, in a tag, and live; `bash scripts/pipeline.sh status` shows the queue and the watcher's verdict.
- `bash scripts/wt.sh done` removes the worktree and stops its dev hub.
- Shipping to the live hub (`ship.sh`, `rush-ship.sh`) only on Jesse's word; see the `ship-home` skill.

## Background and long runs
Heavy jobs (tests, builds, temporary servers) go through `bash scripts/jobs/job.sh run ...`; see [dev-jobs.md](dev-jobs.md). Do not poll them: wait for the exit.

## Shared preview

Use this when two or more sessions have finished UI work waiting (owner rule, 2027-01-02). One preview pass replaces a queue for the dev hub.

1. Each session commits its work, releases any dev-hub lease, and reports its branch, head commit, the screens and steps that show the change, and any kit tag it needs. It does not start its own preview.
2. The coordinating session starts one throwaway worktree from current `main` and merges those branches into it. It never pushes that branch.
3. It starts the dev hub once, views every listed screen at desktop and phone width, and sends each session its findings.
4. Each session fixes its own findings, runs its own tests and lands its own change. The combined copy proves nothing about the tests.
5. Remove the throwaway worktree.

Preview alone when there is only one change, or when it touches sign-in, credentials or child and teen limits, where a failure must point at one branch. A branch that conflicts in the merge previews alone.
