# Evidence survival on the V question (decision sheet item 8)

Read-only analysis of recorded runs; no model, Stack or hub touched. Data: 37 V run files in `research-heldout-round4-v-runs/` (27 carry a timeline: 9 passed, 18 failed; the rest are raw chat responses or logs), the round 3 and 4 reports, the 2026-11-01 senior diagnosis, and `docs/plans/research-tiers-2026-11-01.md`.

## What the files can and cannot show

Each `.out` holds the stage timeline with counters, the query list, source site and title, the answer and the verdict. It does not hold page text, note text or the writer's evidence block. So:

- "fetched" is proven only for the pinned Wikipedia article: the timeline gives its character count (about 8,500) and which sections the picker read.
- "noted" cannot be checked per fact. "Delivered" is inferred from the backbone section list. "Asserted" is my keyword match on the answer, eyeballed on several answers.
- "Cited" is nearly always one source (the backbone article, numbered [1], [33], [61] or [68]). It was never wrong when the right article was pinned, but is too coarse to prove a claim sits next to its passage.

Needed facts (from the senior report): F1 the subject is the weekly 1984 to 1985 NBC series, not the miniseries; F2 why it ended (March 1985, ratings 36th to 57th of 77, half budget); F3 what the makers planned (three conclusion scenarios, the 1989 sequel proposal, one unfilmed episode); F4 follow-ups (comics, novels, 2009 reboot).

## Six failed runs

Columns: S searched, F fetched, D delivered, A asserted, C cited. Y yes, n no. "N" (noted) is left out: unprovable.

| Run | Pin | Fact | S | F | D | A | C | Loss point |
|---|---|---|---|---|---|---|---|---|
| run1 | 1983 miniseries, "settled" | F1 to F4 | n | n | n | n (F4: novelization only) | n | wrong entity pinned; all 9 queries say "1983 miniseries" |
| run3 | 1983 miniseries | F1 to F3 | n | n | n | n | n | wrong entity; also 1 page read, 4 of 6 parts uncovered |
| after06c-v3 | 1983 miniseries | F1 to F3 | n | n | n | n | n | wrong entity; plan cut at its deadline, 2 searches, 0 pages |
| final-v3 | 1984, right | F2, F3 | Y | Y | Y | Y | Y | none |
| | | F4 | Y | Y | Y (Comic book read) | n | n/a | writer ignored it |
| after79c-v1 | 1984, right | F2 | Y | Y | Y | Y | Y | none |
| | | F3 | Y | Y | Y (Aftermath read) | half (scenarios yes, 1989 proposal no) | Y | writer thin |
| | | F4 | Y | Y | n (Comic book seen, not read) | n | n/a | lost before the writer (section choice) |
| final-v6 | 1984, right | F2 | Y | Y | Y | Y | Y | none |
| | | F3 | Y | Y | Y | half (no 1989 sequel, no unfilmed episode) | Y | writer thin; only 4 searches, 2 pages |
| | | F4 | Y | Y | n (Comic book not read) | n | n/a | lost before the writer |

Reading: in run1, run3 and after06c-v3 the right article was never searched or fetched, because the pin took the miniseries and every query carried "1983 miniseries". In final-v3, nothing was lost until the writer, who stated the 1989 proposal and scenarios but named no comic, novel or reboot. In after79c-v1 and final-v6 the Comic book section was never read, and the writer also thinned F3.

## All 18 failed runs, by dominant loss point

| Dominant loss | Runs | Count |
|---|---|---|
| Wrong entity pinned (miniseries): run1, run2, run3, after06c-v3, final-v1, final-v2 | all facts lost | 6 |
| Scorer false-fail: answer states scenarios, the 1989 proposal and the cancellation, but none of the topic keywords ("second season", "planned", "intended ending", "interview") appears: after3fixes-v2, after3more-v1, after3more-v2, final-v4, after79c-v2 | no evidence lost | 5 |
| Writer ignored or thinned delivered material: final-v3, after881-v2, final-v6, after79c-v1 (the last also lost F4 before the writer) | F3 or F4 lost | 4 |
| Name check flags (after06c-v1, after881-v3, after9b9-v-run2): writer distortion or checker false positive, not decidable without the evidence text | one name | 3 |
| Never searched or never fetched with the right entity pinned | | 0 |

Anomaly: after79c-v2 picked the miniseries yet read Aftermath and Reception and wrote all the facts; I counted it as a scorer false-fail and could not explain the pick from the files.

When 1984 was pinned, the backbone held Aftermath, Reception and Production notes in all 11 failed runs that pinned 1984, so F2 and F3 were delivered; Comic book was read in 5 of those 11 failed runs, so F4 delivery failed in the other 6. Web search added almost nothing: across the 27 runs the only relevant non-Wikipedia hosts are IMDb and a finale tracker, none carrying the planned-next or follow-up facts, and 40 to 60 percent of listed sources are junk for "V" (singer, Visa, social video). The fan wiki and the unfilmed-episodes page that the senior report named never appear. Search recall is weak, but the pinned backbone masks it.

## What stage loses the most

By count, the entity pin (6 of 18) is the only stage that loses everything. After it, nothing is lost at fetch: the pipeline reads the pinned article by title, not through search. Next largest are scorer false-fails (5), which are not evidence loss, then writer omission (4), then section choice dropping Comic book (a pre-writer loss, F4 only).

## What this implies

The "fix notes and evidence passing before search depth" rule is only partly supported. No failure is "fetched but lost in notes" (note content is invisible, and the ledger duplicates the backbone for pinned runs). Recommended order:

1. Pin the right edition. Make the 1984 article a candidate whenever the question says "80s" or "one season", and make "settled" depend on a check against the question's decade and "not the 2000s one". This removes the only total-loss mode.
2. Repair the scorer before reading failure counts as evidence loss: about 5 of 18 failures are false. Add a judge fallback or count a topic covered when a supported claim from the matching section is stated.
3. Evidence passing: always read the follow-ups section (Comic book) when the plan has a "what came after" part, and require one sentence per plan part in the writer's instructions. This targets the writer and section-choice losses.
4. Search depth and query work last. The right source is already fetched by title; queries that add "interview" or "season two plans" mostly return nothing or junk.

## How sure I am

- High: wrong-entity pins cause total loss (6 runs, plain from queries and pick replies).
- Medium: the false-fail count; I matched the keyword list by hand and did not re-run the scorer.
- Low: "noted", web-page "delivered", and the writer-ignored cases. A fact I call ignored could have been cut by the evidence cap or the section limit inside the 8,500-character backbone, which the files do not show.
- Not shown: any note text, the writer's evidence block, what the "0 rows" counts mean (many queries show 0 rows while 60 to 80 sources are listed; I read it as one scope only, not proven), and live search health on the run dates.
