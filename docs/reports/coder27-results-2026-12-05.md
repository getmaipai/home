# 27B coding tier against Luna, Sonnet and Max (2026-12-05)

Model: maipai-coder, Qwen3.8-27B UD-Q4_K_M, served by the Stack coding role. Every run counts only when its receipt shows the 27B served it (the Standard coder is whatever the coding role holds, so a Max lease swaps it out); mixed runs are marked and excluded. Wall times come from 2 to 3 parallel streams and a video render window (from 23:51), so only resolved counts are the claim. Our harness, one run per task, not leaderboard-comparable.


## SWE-bench Multilingual, condition NT
27B tasks graded so far: 39 of 39. Compared on the same tasks only.

| Arm | Resolved (on the 27B's graded tasks) | Empty patches |
|---|---|---|
| q27 | 26 of 39 | 1 |
| max | 28 of 39 | 0 |
| sonnet | 28 of 39 | 8 |
| luna | 14 of 39 | 9 |

Max on all its graded tasks: 28 of 39.

27B failures: axios__axios-6539, babel__babel-15445, babel__babel-15649, facebook__docusaurus-8927, facebook__docusaurus-9183, mrdoob__three.js-25687, mrdoob__three.js-26589, preactjs__preact-2927, preactjs__preact-3345, preactjs__preact-3562, preactjs__preact-3567, preactjs__preact-4436, vuejs__core-11899

Not counted (receipt does not show the 27B or it was swapped; rerun): none

## SWE-bench Multilingual, condition T
27B tasks graded so far: 15 of 39. Compared on the same tasks only.

| Arm | Resolved (on the 27B's graded tasks) | Empty patches |
|---|---|---|
| q27 | 11 of 15 | 2 |
| max | 12 of 15 | 0 |
| sonnet | 11 of 15 | 3 |
| luna | 4 of 15 | 4 |

Max on all its graded tasks: 31 of 39.

27B failures: babel__babel-15649, facebook__docusaurus-10309, facebook__docusaurus-8927, immutable-js__immutable-js-2006

Not counted (receipt does not show the 27B or it was swapped; rerun): babel__babel-15445, preactjs__preact-3345

## Hard rungs (receipts, acceptance test; 27B)

| Arm tag | Task | Verdict | Steps | Secs | Served by |
|---|---|---|---|---|---|
| q27h8 (valid) | h01_alarm_cancel_list | TIMEOUT (wall-clock cap hit)  flags=['OVER-BUDGET', 'TIMEOUT | 114 | 2426 | qwen3.8-27b-ud-q4-k-m |
| q27h8 (valid) | h02_video_upscale | DONE  flags=['RETRIED']  steps=36  secs=617 | 36 | 617 | qwen3.8-27b-ud-q4-k-m |
| q27h8 (NOT 27B (rerun)) | h03_queue_score_order | DONE  flags=['RETRIED']  steps=50  secs=551 | 50 | 551 | qwen3-8-flash-next-177b-huihui-abliterated-iq4-xs |
| q27h8 (valid) | h04_fpcalc_discovery | TIMEOUT (wall-clock cap hit)  flags=['RETRIED', 'PI-CRASH',  | 52 | 2586 | qwen3.8-27b-ud-q4-k-m |
| q27h8 (valid) | h05_judge_fallback | DONE  flags=['RETRIED']  steps=53  secs=1922 | 53 | 1922 | qwen3.8-27b-ud-q4-k-m |
| q27h8 (NOT 27B (rerun)) | h06_close_apps_ladder | REVIEW (the model connection crashed in the last turn (after | 24 | 2166 | qwen3.8-27b-ud-q4-k-m |
| q27h8 (valid) | s01_splash_memory_cap | DONE  flags=['RETRIED']  steps=62  secs=2314 | 62 | 2314 | qwen3.8-27b-ud-q4-k-m |
| q27h8 (valid) | s02_tier_room_reduced | DONE  flags=[]  steps=27  secs=403 | 27 | 403 | qwen3.8-27b-ud-q4-k-m |
| q27r1 (valid) | b01_rough_cut | REVIEW (the self-audit reports unfinished items: 4. `runRoug | 91 | 1296 | qwen3.8-27b-ud-q4-k-m |
| q27r1 (valid) | b02_film_lines | DONE  flags=[]  steps=77  secs=1150 | 77 | 1150 | qwen3.8-27b-ud-q4-k-m |
| q27r1 (valid) | b03_film_repair | DONE  flags=[]  steps=39  secs=1228 | 39 | 1228 | qwen3.8-27b-ud-q4-k-m |
| q27r1 (valid) | b04_voice_talk_cue | DONE  flags=[]  steps=60  secs=795 | 60 | 795 | qwen3.8-27b-ud-q4-k-m |
| q27r1 (valid) | b05_saved_templates | TIMEOUT (acceptance test not green (new failures: rating and | 153 | 2419 | qwen3.8-27b-ud-q4-k-m |
| q27r2 (valid) | r01_synth_impression | DONE  flags=[]  steps=24  secs=534 | 24 | 534 | qwen3.8-27b-ud-q4-k-m |
| q27r2 (valid) | r02_voice_match | TIMEOUT (wall-clock cap hit)  flags=['RETRIED', 'TIMEOUT', ' | 106 | 2432 | qwen3.8-27b-ud-q4-k-m |

Wall times: chains A and B ran as 2 streams on the 27B, so timing is contended; only resolved counts are the claim.


Baseline NT: 26 of 39 resolved (valid 27B receipts). Failures: 13.

## (a) Thinking high (NT, same task, default medium vs high)
Failed tasks rerun with high and valid: 6 of 13. Newly resolved: 1 (mrdoob__three.js-25687).
Wall time on those tasks: medium 5610 s, high 7783 s (contended, 2 streams). Not run: 7 failed tasks. Regression check on passed tasks: not run (scope cut).

## (b) Test-oracle retry (condition T: visible tests runnable, failures fed back, up to 2 repair rounds) vs NT
T tasks valid: 15 of 39. Of the NT failures that have a T result: 2; newly resolved in T: 0 (none).
Regressions (passed NT, failed T): 2 (facebook__docusaurus-10309, immutable-js__immutable-js-2006). T resolved 11 of 15; the same tasks in NT: 13 of 15.
Wall time T vs NT on those tasks: 14888 s vs 11682 s (contended).

## Dropped by the owner's scope cut
best-of-3 with tests as judge, and the old-vs-new setup rerun (T3): not run.
