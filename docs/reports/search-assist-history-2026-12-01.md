# Search assist with prior exchange - 2026-12-01

Measurement for the history-aware head. The 300 labeled rows in `search-recency-04-labels.json` keep their recorded SHA-256 id split (60% tune, 40% held-out); 14 synthetic follow-ups from `search-assist-history-1` receive the same deterministic split. `recency` is the recorded search stand-in (needs a fresh web search); `stable` and `no_tool` are no-search. Each of three seeded repeats fits only its tune rows. The new threshold is the lowest common threshold whose `stable` + `no_tool` false-search rate is at most 2% in every held-out repeat.

| Head | Threshold | Held-out TP / FP / FN | Precision | Recall |
|---|---:|---:|---:|---:|
| Existing head, current message only | 0.604421 | 121 / 0 / 8 | 100.0% | 93.8% |
| History head, current + prior exchange | 0.484403 | 125 / 1 / 4 | 99.2% | 96.9% |

The paired 95% bootstrap interval for the precision difference (history minus existing) is −2.75 to 0.00 percentage points; for recall it is −1.56 to +7.97 points. These three repeats do not establish a general improvement.

Measured incident scores (existing → history; history threshold 0.484403): `search it` after the Die Hard Dracula lookup 0.061 → 0.811; `omg search it` 0.067 → 0.836; `is it real?` 0.117 → 0.776; `wrong` 0.006 → 0.726; `thanks` after chit-chat 0.001 → 0.038. The standalone lookup scored 0.540 under the existing 0.604421 threshold and 0.564 over the history threshold.

Candidate weights and frozen unit-test vectors are in `backend/src/lib/searchAssist/__fixtures__/weights-history.json` and `history-score-vectors.json`. The candidate weights have not been published as a new pinned release; this worktree is not landed or pushed.
