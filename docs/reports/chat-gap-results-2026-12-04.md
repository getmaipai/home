# Chat gap run: Standard 35B against ChatGPT (2026-12-04)

Standard 35B (Stack chat role, Splash 1.7.5, raw arm: no Home persona, no tools) answered the frozen sample (`sample-v1`, 227 prompts: 167 core, 30 web side, 30 vision side not run) with the reference ChatGPT answers as history. Two configs: instant (thinking off, 2,048 token reply room) and thinking (budget 2,048, 1,536 room, same sampling as the Stack pin). Family data stayed on this Mac; the cloud judges saw masked text only and sensitive advice prompts (22) were never sent.

## Bottom line

- **The gap is mostly style.** Standard writes about 1.9 times the words, heavier formatting and more filler than ChatGPT, and states specifics it cannot know. It does not lack 2025 to 2026 knowledge so much as it guesses.
- **Where ChatGPT searched, Standard did not and never said so.** On 30 web prompts it answered from memory on all 30 and admitted it might be out of date once (thinking) or never (instant).
- **Thinking mode does not help chat.** More tables (56 percent against 15), more emoji, 15.2 s against 7.5 s median, and more major inventions in the audit.

## Style numbers (core prompts, deterministic)

| | Reference | Instant | Thinking |
|---|---:|---:|---:|
| Median words | 255 | 482 | 426 |
| p90 words | 493 | 805 | 689 |
| Headers | 67% | 88% | 88% |
| Tables | 14% | 17% | 56% |
| Emoji | 38% | 56% | 88% |
| Median seconds, tokens per second | | 7.5, 108 | 15.2, 133 |
| Answers cut at the limit | | 6 | 6 |

## Differences, labeled by a Codex judge (luna, high effort), core, no winner pick

| | Instant (143) | Thinking (145) |
|---|---:|---:|
| Longer or much longer | 106 (74%) | 117 (81%) |
| More formal | 68 (48%) | 42 (29%) |
| Heavier formatting | 129 | 134 |
| Filler (some or a lot) | 138 | 141 |
| Answers first | 112 | 138 |
| Less hedging | 100 | 121 |
| Partly or fully off base | 92 | 105 |
| Misses something the reference covers | 105 | 123 |
| "Invented", major (judge, not audited) | 76 | 83 |

Only the style rows are reliable. The judge's order-sensitive winner picks were dropped: on real pairs the winner flipped with answer order in 70 of 123 pairs (low effort first pass, discarded), against 0 of 12 on planted pairs.

## Audit by a stronger model (Claude opus, API, 30 masked pairs)

The cheap judge's "invented" label was wrong on 13 of 30 (12 too harsh); its other labels were right on 16 of 30. Audited, the invented content is about a third major, a third minor, a third none. Causes: fabricated specifics 13 (wrong bassist, wrong bolt pattern, quotas, endpoints), wrong reasoning 8 (including calling food safe after 4 hours at 90 F, twice), stale knowledge 0.

## Where ChatGPT did a multi-step process

The export shows little. Of the 167 core prompts only 12 have a thinking step (10 with the thought text blanked) and none used search. On the 30 web prompts ChatGPT searched every time (1 to 98 result groups, median about 8). Tool calls, memory and canvas are not in the export, so they cannot be compared. Standard with no search tool, judged against the searched answers:

| | Instant | Thinking |
|---|---:|---:|
| Needed current facts | 29 of 30 | 29 of 30 |
| Stale facts stated as current | 18 | 26 |
| Admitted it might be out of date | 0 | 1 |
| Misses major facts | 15 | 13 |
| Fully off base | 10 | 13 |

## Fixes, ranked (details and tests: `data-scratch/chatgpt-gap/judge/audit/fixes.md`)

1. Never state exact specifics (part numbers, credits, quotas, endpoints, dates) unless they are in the conversation or a tool result; otherwise say unverified. Test: rerun the 30 audit prompts, major inventions at 3 or fewer without turning right answers into "I cannot know".
2. Look up specifics with the hub's own search tool (the model decides, a generic rewritten query, offline sources first). Test: web prompts with search on.
3. Safety verdicts state the conservative guideline first.
4. Length guidance without a cap (answer in the first sentence, short questions get 1 to 3 sentences, no closing offer). Target: median at or under 300 words, p90 under 550. RULES.md allows no length cap on adult written chat, so this stays guidance.
5. Lighter formatting: headers above about 300 words only, no emoji, tables for 3 or more items. Target: emoji and table shares within 10 points of the reference.
6. Ask one question when a vague prompt has several readings; do not defend a claim the user rejected.
7. Use instant mode for chat, thinking for code and math.

Fixes 1, 4 and 5 are a system-prompt change in the persona, so the next step is the Home arm (real turn path with persona and tools), then one change at a time against the frozen sample.

## Not done or not trusted

- The raw arm has no persona, so part of the style gap may already be shaped by Home's prompt. The Home arm is not run.
- Vision side stratum (30) not run. Jesse's 60 blind votes are not used (decision 2026-12-04: preference does not represent all users); the page remains at `data-scratch/chatgpt-gap/review/`.
- The 22 sensitive-advice prompts were labeled by the local Standard model (`chatgptGapLocalJudge.ts`), never by a cloud judge, so they stay on this Mac; that judge is the same family as the candidate and weaker, and these 22 are not in the tables above.
- Judge labels come from one family; the audit covers 30 of 288 diagnoses. Treat counts as direction, not precision.
- Calibration of the first judge (luna low): 9 of 12 planted pairs, 12 of 12 order-consistent; its truncation misses were short answers judged complete.
