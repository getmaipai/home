# Count ratchets

`bash scripts/ratchets.sh` counts backend routes, SQLite tables, unique settings keys, tracked files over 1500 lines, and the largest static import cycle in each workspace. It fails when a count rises above `scripts/ratchets-baseline.json` without a matching `Ratchet-raise: <count> <reason>` commit trailer.

To raise a count, include that trailer in the commit message, then run `bash scripts/ratchets.sh` and commit the updated baseline. `bash scripts/ratchets.sh --no-write` checks without changing the baseline. After intentional reductions, the script lowers the baseline automatically.

The check runs it with `--no-write` as part of `bash scripts/check.sh --pre`, which the lander also runs. Trailers are read from the commits since `main`.
