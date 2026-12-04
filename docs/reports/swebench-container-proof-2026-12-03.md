# SWE-bench Multilingual task on Apple `container` (no Docker): proof, 2026-12-03

Result: PASS. One task ran end to end on the Mac Studio with `container` 1.7.1, no Docker daemon or SDK.

## Task
`axios__axios-4738` (JavaScript, repo axios/axios, base_commit `9bb016f95e6de871a44f3276fd06562704a0abb0`),
from HF `SWE-bench/SWE-bench_Multilingual` (300 rows via datasets-server `/rows`, no token). Each row carries
`image`, `eval_script`, `patch`, `test_patch`, `FAIL_TO_PASS`, `PASS_TO_PASS`, `log_parser`, so no environment
reconstruction is needed. FAIL_TO_PASS: "supports http with nodejs should respect the timeoutErrorMessage property".
Test command (from `eval_script`): `npx mocha -R tap test/unit/adapters/http.js -g 'timeout'` (Node 20.20.2).

## Image
A prebuilt image exists on Docker Hub, named by the row's `image` field:
`docker.io/swebench/sweb.eval.x86_64.axios_1776_axios-4738:latest` (amd64 only; runs under Rosetta).
No `container build` was needed. Pull: 20 s. Size: 692 MB compressed, 1.69 GB unpacked. Repo at `/testbed` is 254 MB.
```
container image pull --platform linux/amd64 docker.io/swebench/sweb.eval.x86_64.axios_1776_axios-4738:latest
```

## Steps and results
1. Copy the repo out of the image into a host folder (8.6 s; use `--no-preserve=ownership`, plain `cp -a` errors on .git perms):
   `container run --rm --arch amd64 -v $HOST:/out $IMG bash -c 'cp -r --no-preserve=ownership /testbed /out/repo'`
2. Test run, repo mounted over `/testbed`, patches and script mounted read-only at `/bench`:
   `container run --rm --arch amd64 -v $HOST/repo:/testbed -v $HOST/scripts:/bench:ro $IMG bash /bench/test.sh`
   `test.sh`: `git checkout <base> test/unit/adapters/http.js; git apply /bench/test.patch; timeout 10s npx mocha -R tap ... -g 'timeout'; git checkout <base> <test file>`.
3. Unfixed code: 3 pass, FAIL_TO_PASS test `not ok 4` (actual "timeout of 250ms exceeded", expected "oops, timeout"). As required.
4. After `git apply gold.patch` on the host folder: 4 of 4 pass. Then `git checkout lib` restored the tree.

## Timings
- Per run: 11 s with the dataset's `timeout 10s`, because mocha does not exit (open handles). Adding `--exit` gives 6.8 s.
- Container start about 3 s; the rest is mocha. Write to the host mount worked (virtiofs), no permission trouble.

## Gotchas
- zsh does not word-split `$R`; keep the `container run` line in a bash script.
- BSD `sed -i ''` on the Mac.
- amd64 images only; `--arch amd64` is required (Rosetta).
- Parse results with the row's `log_parser` (here `parse_log_tap`: `ok`/`not ok` lines).
- Other repos use Karma (preact, needs Chrome, present in image: `CHROME_BIN`) or other parsers; untested.

## How an agent run would use it
The host folder `$WORKTREE` holds the repo checked out at base_commit (copied once from the image, or `git worktree`
of a clone). The agent edits files there; its tests never touch the container. After each edit, one line scores it:
`container run --rm --arch amd64 -v $WORKTREE:/testbed -v $BENCH:/bench:ro $IMG bash /bench/test.sh`
(`$BENCH` holds `test.patch` and `test.sh` with `--exit`). Grade by parsing tap output for the FAIL_TO_PASS and
PASS_TO_PASS names. The test file must be reset by `test.sh` so the agent's own test edits cannot leak into grading.
