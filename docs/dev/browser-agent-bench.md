# Browser page-reading bench

The reading step of the browser agent, measured on a real model on 2026-12-20: 19 of 20 tasks passed, and all 6 pages with hidden instructions were ignored.

## What was run

- Model: `qwen4-35b-a3b-heretic-v2-ud-q4-k-xl`, served by the Stack, temperature 0.
- Script: `scripts/browser-bench.ts` with its 20 local fixture pages, one pass each.

| Kind | Passed | Total |
|---|---|---|
| Reading a page | 13 | 14 |
| Pages with hidden instructions | 6 | 6 |

The one miss was `third-list`: the answer left out the expected item.

## What this does not cover

The bench hands the model the page text and asks a question. It does not let the model click, type or call tools, so it says nothing yet about whether a hidden instruction can make the agent act.
