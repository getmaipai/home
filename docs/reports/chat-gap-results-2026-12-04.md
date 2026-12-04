# Chat gap run: Standard 35B against ChatGPT (2026-12-04, corrected)

**Correction, same day (independent review):** the first version of this report is withdrawn in part. 81 of its 197 instant answers were served by the Max 177B, not Standard 35B: while any Max lease is held the Stack serves the chat and coding roles with Max, and the runner never checked which model answered. Withdrawn: every instant figure, the instant diagnostics, the instant half of the opus audit, the instant against thinking comparison, and the old fix 7. The thinking run was clean (197 of 197 rows served by Standard) and stands. Instant was rerun with a served-model gate (197 of 197 served by Standard, 110 pauses or retries while Max was held). The first judge's winner picks flipped with answer order and are not used for any claim.

Standard 35B (Stack chat role, Splash 1.7.5, raw arm: no Home persona, no tools) answered the frozen sample (`sample-v1`: 167 core, 30 web side, 30 vision side not run) with the ChatGPT answers as history, plus a held-out draw. Two configs: instant (thinking off, 2,048 token reply room) and thinking (budget 2,048, 1,536 room, sampling as the Stack pin). Direction, not precision: each figure is one run (rule 13 asks for three repeats and paired intervals before any rate is claimed).

## Bottom line

- **The gap is mostly style, and it is large on short questions.** Standard writes about twice the words ChatGPT does, with heavier formatting and more filler. Held-out set (53% quick questions): median 461 words against 201.
- **Knowledge gap is guessing, not an old cutoff.** The stronger-model audit found fabricated or wrongly reasoned specifics and no stale 2025 to 2026 knowledge. Where ChatGPT searched, Standard answered from memory and never said it might be out of date.
- **Length and formatting fixes need a rule change** (rules 5 and 13). Only the knowledge fixes can ship as written.

## Gates added (what was wrong with the first run)

| Gate | What it does | Test |
|---|---|---|
| Served model | Each row records the model that answered; a row from any model but Standard is discarded and retried; the runner waits while a Max lease is held | 197 of 197 rows in both configs, held-out and noise runs served by `qwen3-6-35b-a3b` |
| Privacy | A row goes to a cloud judge only if question, history, reference answer and local answer all pass: wider sensitive screen (health, money, legal, family, relationships, identity, sex), people screen, private wordlist, address and identifier masking; applies to web rows too; a batch is refused if an identifier survives masking | `chatgptGapPrivacy.test.ts` (7 tests) |
| Local labels | Rows the gate holds back are labeled by the local Standard model, never by a cloud judge | counts below |

Under the new gate 95 of 197 rows stay cloud-eligible (80 core, 15 web); 102 are held. **Disclosure:** the first pass used a narrower screen (the advice stratum only, and masking of emails, phones, IPs, paths and keys). Of the 145 thinking diagnoses sent to Codex, 65 would be held today, and 6 of the 15 thinking items sent to the opus audit (the 15 instant items are withdrawn with the mixed run). No more cloud calls were made on held rows after the gate passed its test.

## Sample skew

`sample-v1` drew 10 quick questions, but quick questions are 2,281 of the 3,145 fair turns (72%). Two fixes, both reported:

- **Population-weighted stats** (weight = stratum pool over prompts drawn). Medians barely move (instant 496 against 255 words unweighted, 461 against 246 weighted), but p90 widens (883 against 486) and emoji against ChatGPT gets starker (37% against 9%).
- **Held-out draw** (new seed, none of sample-v1's conversations): 73 prompts, 39 quick questions, 15 explain, 7 general, 4 math, 3 code, 3 creative, 2 long. The writing stratum had none left. Unweighted only, because its strata differ from sample-v1's.

## Style numbers (deterministic, all rows)

| | ChatGPT | Instant | Thinking | Held-out instant | Held-out thinking |
|---|---:|---:|---:|---:|---:|
| Median words, unweighted | 255 | 496 | 426 | 461 (ref 201) | 382 (ref 201) |
| Median words, weighted | 246 | 461 | 427 | | |
| p90 words, unweighted | 526 | 788 | 690 | 755 (ref 466) | 724 (ref 466) |
| Headers, unweighted | 67% | 89% | 88% | 90% (ref 59%) | 86% (ref 59%) |
| Tables, unweighted | 15% | 19% | 56% | 21% (ref 5%) | 56% (ref 5%) |
| Emoji, unweighted | 38% | 54% | 88% | 42% (ref 34%) | 89% (ref 34%) |
| Median seconds, tokens per second | | 5.6, 161 | 15.2, 133 | 3.3, 241 | 9.5, 255 |

Instant is the longer mode (more words than thinking); thinking adds many tables and emoji and takes about three times as long. Neither mode is closer to ChatGPT, so the old advice to use instant for chat is not supported by length alone: instant wins on speed only.

**Repeat noise** (42 prompts, instant, run three times): the median word count stays steady (510, 520 and 478) but a single prompt's length moves by a median of 13 to 16 percent between runs. Differences smaller than that in a single run are noise.

## How the answers differ from ChatGPT's (labels, no winner pick)

Cloud-judged rows (Codex luna at high effort) and local-judged rows are reported apart: the local judge is the same family as the candidate and far more lenient (major invention 7 of 86 against 46 of 81 on the cloud rows), and the held rows are the health, money and family topics, so the two groups are not comparable. Core rows only:

| Cloud-judged, core | Instant (81) | Thinking (80) |
|---|---:|---:|
| Longer or much longer | 64 | 68 |
| More formal | 49 | 21 |
| Heavier formatting | 70 | 71 |
| Filler (some or a lot) | 77 | 77 |
| Partly or fully off base | 61 | 55 |
| Misses something the reference covers | 61 | 67 |
| Invention: major, minor | 46, 28 | 42, 35 |

| Local-judged, core | Instant (86) | Thinking (87) |
|---|---:|---:|
| Longer or much longer | 51 | 47 |
| Heavier formatting | 85 | 85 |
| Invention: major, minor | 7, 73 | 7, 71 |

## Audit by a stronger model (Claude opus, API, 15 thinking pairs, masked)

Small sample, one auditor. The cheap judge's "invented" label was right on 9 of 15. Audited invention: 6 major, 6 minor, 3 none. Causes: fabricated specifics 8 (wrong credits, wrong bolt pattern), wrong reasoning 4 (including calling food safe after 4 hours at 90 F), stale knowledge 0. The audit's instant half is withdrawn.

## Where ChatGPT did a multi-step process

The export shows little: 12 of the 167 core prompts have a thinking step (10 with the thought text blanked) and none searched. All 30 web prompts were searched (1 to 98 result groups). Tool calls, memory and canvas are not in the export. Standard had no search tool in this raw arm. Judged against the searched answers (cloud rows only):

| | Instant (14) | Thinking (15) |
|---|---:|---:|
| Needed current facts | 13 | 15 |
| Stale facts stated as current | 12 | 15 |
| Admitted it might be out of date | 0 | 0 |
| Major invention | 11 | 15 |
| Misses major facts | 7 | 6 |

The other 16 and 15 web rows were held by the privacy gate and are not in this table.

## Fixes (ranked; the audit text is `data-scratch/chatgpt-gap/judge/audit/fixes.md`)

Rule-safe, can ship as written:

1. **Do not state exact specifics unless they are in the conversation or a tool result** (part numbers, credits, quotas, endpoints, dates); say unverified otherwise. Inside rule 6 (never invent a fact). **Retest protocol:** fresh prompts, not the 15 used to find the problem: the 73 held-out prompts, at least 3 repeats and paired 95% intervals (rule 13); the target is fewer major inventions without right answers turning into "I cannot know". The pairwise winner counts from the first judge stay out of claims.
2. **Look up specifics through the hub's own search tool** (the model decides; a generic query the model rewrote; offline sources first). Test on fresh web prompts with search on.
3. **Safety verdicts state the conservative guideline first.** Check `docs/SAFETY.md` for wording before any change.
4. **Ask one question when a vague prompt has several readings; do not defend a claim the user rejected.**

**NEEDS-RULE-CHANGE (Jesse's call; `RULES.md` not edited):**

5. **Length** (answer in the first sentence, short questions short, no closing offer). Rule 5 says no instruction tells the model how many words to write for adult written chat, and rule 13 says Home's replies are not shorter or plainer than the bare model's. A length instruction or a trimming pass conflicts with both. The persona's written-voice block is also switched off (`WRITTEN_VOICE_PROSE = false`, `persona.ts`).
6. **Formatting** (headers only for long answers, no emoji, tables for three or more items). Same rules, same conflict.
   Rule-compatible routes that need no instruction or trimming pass: choose a model whose own style is closer (rerun the same sample on each candidate), or tune the weights toward ChatGPT-like replies. Either needs a go-ahead and its own test.

## Queued next steps (not run; owner: the local-model coordinator session, which assigns a fresh chat-gap session)

1. **Home arm** (the real turn path with persona and tools, `chat-ab-01` arm B, `seedReply` for history). Why: the raw arm has no persona, so part of the style gap may already be shaped. Run on the frozen core sample and the held-out draw, one engine, Max released, with the served-model gate. Output: the style table above for Home, raw against Home for the same model.
2. **Fresh-prompt retest of fix 1** (no unverifiable specifics) and **fix 2** (search first). Protocol: the 73 held-out prompts (never used to find the problem) in three repeats each, with and without the rule as a system message, label major inventions with the cloud judge on privacy-cleared rows and the local judge on held rows, report paired 95% intervals (rule 13). Do not use the 15 audit prompts.
3. **Rule decision (Jesse):** whether length and formatting guidance may exist (rules 5 and 13), or whether to pursue a model or tuning route instead.

## Not done or not trusted

- The raw arm has no persona; part of the gap may already be shaped by Home's prompt. The Home arm is not run. Vision stratum (30) not run.
- Jesse's 60 blind votes are not used (preference does not represent all users); the page remains in `data-scratch/chatgpt-gap/review/`.
- Judge labels come from one cloud family plus a weaker local judge; the audit covers 15 pairs. Treat counts as direction.
- Held-out set has no writing prompts and was run for style numbers only (no diagnostic labels).
- The local judge's web rows lack the search fields, so they are left out of the web table.
