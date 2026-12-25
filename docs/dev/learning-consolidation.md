# Learning consolidation and the extra fact types

Page type: developer reference. Summary: idle-time upkeep for what Home learned (decay, expiry, a look for the opposite, replay, retraction, a "still true?" queue) and three more fact types (device brand, taste, routine) with a sincerity rating and a fitting report. Both are off until an admin turns them on.

Code: `backend/src/lib/learning/`. Tests: `backend/tests/learning/consolidation.test.ts`, `kinds.test.ts`.

## Flags (both default off, both need `learning.enabled`)

| Key | What it turns on |
|---|---|
| `learning.consolidation.enabled` | `runConsolidation` and the once-a-minute `consolidationTick` in `index.ts`. While on, the online rule holds a candidate at `candidate` until a pass has looked for the opposite (told facts are exempt). |
| `learning.kinds.enabled` | Writing `device_brand`, `taste` and `routine` facts. Off: `recordEvidence` returns "not written". |

## Consolidation (`consolidation.ts`)

It maintains and never decides: no model call, no reply waits for it, and any addressed turn stops a run (`markBusy`, `yieldCheck`). Triggers: encounter end, five quiet minutes, a correction, a split or merge, and a daily run.

| Pass | Rule |
|---|---|
| Look for the opposite | A candidate with a rival value of the same type (one-cardinality) gets `conflicts_with` on both rows and is not released. Otherwise a weightless marker entry records the look, and the held candidate is re-evaluated by the normal rules. |
| Decay and demote | `settle` reads evidence only. Confirmed under 0.7 returns to `candidate` and is queued. Under 0.3 is `expired`: `valid_to` set, text in the past tense, status `archived`. Saying a fact aloud never refreshes it. |
| Prune | `seen_once` with no second group after 30 days, and a candidate with no new group after 90, are tombstoned. |
| Retraction | `retraction.ts`: a fact whose `derived_from` lists a retracted, expired or forgotten one is recomputed without the inference evidence that cited it; one resting on nothing else is forgotten. Also used by "that is wrong" and "forget". |
| Replay | The 20 confirmed facts checked longest ago are re-scored from their evidence. A replay can correct and demote, never promote. |
| Queue | One `open_questions` row per demoted fact: kind `clarify_fact`, source `learning:still_true`, `subject_id` the memory id. `cl-curiosity` reads the pending rows and applies its own gates. Rows close when the fact expires or is forgotten. |

Markers (`markers.ts`) are entries with `source_id` starting `consolidation-` inside `confidence_evidence`, updated in place. `evaluate` and the People page ignore them, so no column or migration was added.

## Fact types (`promotion.ts`)

- `device_brand`: two reads at 0.8 or more from separate sources, or one read plus a lookup. A logo marked `in_program:` (inside a program or an ad) is ignored. The confirmation floor is 0.8, not 0.9: two logo reads can reach 0.82 at most. This departs from the design table; the owner should confirm it.
- `taste`: entries with `source_ref` starting `cue:` (clothing, a gift) are ignored for groups, so the fact stays `seen_once` and the verdict carries `prompt_question`. Confirmed by three uses spread over 14 days, told on two days, or told once and seen once.
- `routine`: the same pattern on 5 distinct days inside any 14-day window. `mayTellOthers` is false for it.
- `maySayAloud`: only `confirmed`.

## Sincerity (`sincerity.ts`)

`rateSincerity` marks a told statement doubtful from laughter, a sarcastic phrase, or a conflict with a confirmed fact. A local model may propose a score; it can only add doubt, and an invalid score is ignored. `recordToldStatement` writes the told entry with `doubtful`, which enters at +1.0 instead of +4.0.

## Fitting report (`fitting.ts`)

`bun run scripts/learning-fit.ts` (from `backend/`) replays the synthetic persona logs in `fixtures/households.json` through the real rules and prints the false-positive and miss rate per fact type. It changes no weight and is never run on real data. First result: no false positives; misses for hobby (three sessions give 0.88, under the 0.9 floor) and taste (three uses give 0.82). Two more misses are fixtures that are short of evidence by design. Whether to move a weight or a floor is the owner's call.
