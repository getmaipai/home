# Chat gap run: Standard 35B against ChatGPT (2026-12-04, corrected)

**Correction, same day (independent review):** the first version of this report is withdrawn in part. 81 of its 197 instant answers were served by the Max 177B, not Standard 35B: while any Max lease is held the Stack serves the chat and coding roles with Max, and the runner never checked which model answered. Withdrawn: every instant figure, the instant diagnostics, the instant half of the opus audit, the instant against thinking comparison, and the old fix 7. The thinking run was clean (197 of 197 rows served by Standard) and stands. Instant was rerun with a served-model gate (197 of 197 served by Standard, 110 pauses or retries while Max was held). The first judge's winner picks flipped with answer order and are not used for any claim.

Standard 35B (Stack chat role, Splash 1.7.5, raw arm: no Home persona, no tools) answered the frozen sample (`sample-v1`: 167 core, 30 web side, 30 vision side not run) with the ChatGPT answers as history, plus a held-out draw. Two configs: instant (thinking off, 2,048 token reply room) and thinking (budget 2,048, 1,536 room, sampling as the Stack pin). Direction, not precision: each figure is one run (rule 13 asks for three repeats and paired intervals before any rate is claimed).

## Bottom line

**Update after the Home arm (later the same day):** the style gap above is the raw model's. Through Home's persona and pipeline the style flips: first-turn answers are median 201 words against ChatGPT's 245 (raw Standard 558), with almost no headers, tables or emoji, and they miss more of what ChatGPT covers. Invention is unchanged. The length and formatting fixes below are therefore superseded, and a specifics rule showed no measurable effect (see the two sections after the fixes).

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

## Home arm results (2026-12-04, first-turn prompts, search off)

Home's real turn path (persona, tools, pipeline) against the Stack chat role, one request at a time, every completion checked to come from Standard 35B (`x-maipai-model`), scratch data directory, Max leases off. Scope cut: first turns only (75 core, 39 held-out; replaying earlier turns needs the reference answers pushed through the proxy), and search is a stand-in that answers "down", so no model-written query left the home and Home answered from memory. What search-first closes is therefore **not measured**.

| First-turn prompts | ChatGPT | Raw Standard | Home |
|---|---:|---:|---:|
| Core, median words (73 compared) | 245 | 558 | 201 |
| Core, p90 words | 431 | 767 | 452 |
| Core, headers, tables, emoji | 67%, 10%, 32% | 93%, 18%, 58% | 23%, 0%, 1% |
| Held-out, median words (38 compared) | 229 | 471 | 172 |
| Held-out, headers, tables, emoji | 55%, 3%, 29% | 95%, 18%, 42% | 18%, 0%, 0% |

Labels (Codex luna-high, privacy-cleared rows only), the 40 core prompts cloud-judged in both arms:

| Against ChatGPT | Raw | Home |
|---|---:|---:|
| Shorter or much shorter | 2 | 24 |
| Lighter formatting / heavier | 1 / 37 | 22 / 11 |
| No filler | 2 | 14 |
| Misses major facts | 5 | 18 |
| Fully off base | 3 | 9 |
| Major invention | 24 | 23 |

**Verdict:** the persona and pipeline close the whole style gap and overshoot it (Home is plainer than ChatGPT, not heavier), but the shorter answers drop content (major misses 5 to 18 of 40, fully off-base 3 to 9) and do nothing for invention (24 to 23). Two findings for Jesse: Home's answers are much shorter and plainer than the bare model's, which rule 13 says should not happen on adult written chat, and Home's own safety check blocked its reply on about 5 percent of rows (6 of 114, same prompt across repeats). **Not run:** 8 of 114 Home rows have no reply (2 never completed, 6 blocked by the safety check); the 30 local-judged rows are not in the label table.

## Fix 1 retest results (fresh prompts, scratch persona copy)

Protocol from the report: the 38 held-out first-turn prompts Home answered (never used to find the problem), 3 repeats each without and with the rule appended to the first system message through the stand-in (`persona.ts` untouched), major invention labeled by the cloud judge, paired difference by prompt with a 95% interval from a bootstrap over prompts (5,000 draws). Only 22 prompts were cloud-labeled in all six runs, so power is low.

| | Without rule | With rule |
|---|---:|---:|
| Major invention (22 prompts x 3 repeats) | 62% | 58% |
| Major misses | 33% | 32% |
| Median words | 174 | 180 |
| Replies containing an "unverified" or "cannot verify" phrase | 0% | 0% |

Paired difference with the rule: -4.5 points, 95% interval -17 to +8: no measurable effect. The target (fewer major inventions without right answers turning into "I cannot know") is not hit, and not reached in the other direction either: replies did not change at all, not even by a caveat phrase. **Canary (run afterwards):** a suffix demanding the word BANANA at the end of every reply was appended through the same mechanism, and all 3 test replies ended with it, so the suffix does reach the model. "No measurable effect" is therefore a real result for this rule wording on this model, not a delivery failure (3 replies, a presence check only).

## Persona change proposed for Jesse (tested on a scratch copy; not applied, `persona.ts` and `RULES.md` untouched)

The tested text, appended to the first system message of each request:

```diff
+ Do not state exact specifics (part numbers, quotas, prices, credits, endpoints, dates, model names,
+ bolt patterns) unless they appear in the conversation or a tool result. If you cannot verify an exact
+ specific, say it is unverified and give the general answer instead.
```

Recommendation: do not land it; it showed no effect. The real lever for invention is search (fix 2) or a different model, and the Home pipeline's cost is dropped content, not style. A change that gives Home's replies back some of the bare model's detail needs a rule 13 decision first.

## Search-first results (2026-12-05, real search, synthetic prompts)

40 fresh public current-fact prompts written for this test (versions, releases, prices, sports, standards; no personal data, none from the export). Home's real turn path against Standard 35B, scratch data directory, no Max lease, served-model gate on every answer-sized completion (the 200-token side call by the 4B model is not an answer and no longer trips the gate). Search on: the Stack's own ddgs sidecar through a logging forwarder (`GAP_SEARCH=real`), the model decides when to search and writes the query; search off: the "down" stand-in. Judge: Codex luna-high with web checking, both answers per item in alternating order, each answer scored alone. One run per arm, so direction only. Latency in this window is contended (video render on the Stack).

| 40 prompts | Search off | Search on |
|---|---:|---:|
| Stale facts stated as current | 51 | 43 |
| Invented or wrong specifics | 31 | 35 |
| Stale plus invented | 82 | 78 |
| Empty or refused replies | 0 | 0 |
| Admits it may be out of date | 10 | 2 |

The model searched on 15 of 40 prompts (generic queries such as "latest stable version of Python release date and features", all current-fact wording, no personal text). Where it searched, stale plus invented went 33 to 29; where it did not (25 prompts, iPhone, World Cup and the like, answered from memory with confidence) 49 to 49. **Pass line (down by a third) not met: -5% overall, -12% on the searched subset.** Two causes seen: the model skips search on questions it thinks it knows, and 9 of 40 search-on replies open with narration ("I'll check ...") before the tool call. Admitting uncertainty also fell (10 to 2). Next lever: a search decision rule for time-sensitive facts that is not an instruction on length (a classifier or the tool description), plus checking that the ddgs snippets reach the answer.

## Persona detail results (2026-12-05)

Why answers drop content: the written adult persona is empty by design (`WRITTEN_VOICE_PROSE = false`); the whole system prompt is "You are Tessa, a private, self-hosted AI assistant ..." plus 13 tools, `max_tokens` 1536, no sampling fields sent. The prompt pieces add no length language, so the shortening is the model's own behavior when it has a system message and tools (the PREFIX-CLASS-01 finding, still true on 35B). Home's median on these prompts is 137 words (ChatGPT 245).

Tested as suffixes on the first system message (scratch, `persona.ts` untouched), 43 core first-turn prompts, one run each, labeled against the ChatGPT answer by Codex luna-high on the 41 rows cleared by the privacy gate in all three arms:

- v1 (second person): "Give the full, complete answer: cover every part of what was asked, with the practical specifics, steps, options, trade-offs and worked examples an expert friend would include. Write in plain prose with simple lists where they help; no emoji and no headers."
- v2 (third person): "The reply is a complete answer: it covers every part of the question with the concrete steps, options, numbers and examples an expert would give, in plain prose with simple lists, with no emoji and no headers."

| 41 rows | Current persona | v1 | v2 |
|---|---:|---:|---:|
| Median words (43) | 137 | 272 | 180 |
| Major misses | 23 | 17 | 25 |
| Major invention | 26 | 25 | 28 |
| Fully off base | 7 | 11 | 10 |
| Filler "a lot" | 1 | 8 | 3 |
| Heavier formatting than ChatGPT | 11 | 23 | 16 |
| Replies with a header (of 43) | 9 | 19 | 6 |
| Emoji (of 43) | 1 | 0 | 0 |

**Verdict: nothing lands.** v1 restores detail (major misses 23 to 17) but also brings back headers (9 to 19 despite the "no headers" words), heavier formatting, filler and more off-base answers, so it loses the style gains; v2 does nothing. Invention is unchanged by both. No length instruction was used, so rule 5 is not touched, and no rule 13 rewording is needed for these two texts. The rule-13 question stands as in the earlier section: Home is plainer and shorter than the bare model. `persona.ts` and `RULES.md` are unchanged and no regression test was added because no persona change passed. Candidate not yet tried: a router-level or per-request lever (rule 14 style adapter or sampling) instead of prompt prose, which the PREFIX-CLASS finding says this model reads as a brevity cue.

## Round 2: search levers and headerless detail (2026-12-05, same prompts, scratch only)

**SUPERSEDED for the search levers (correction, same day):** the lever runs below had search failures the runner did not count (the runner cached the search sidecar address at start; replies reading "I couldn't look that up": baseline rerun 10 of 40, a 12, b 19, abc 32; the first search-on run had 0). The lever table is therefore not valid evidence; the valid search numbers are in "Search assist: rescue against shadow" below. The headerless detail table is unaffected (no search).

Same 40 synthetic prompts, real search, two runs per lever (stale plus invented per run; judge scored both runs of a lever together). Levers sit inside the rules (RULES.md rule 1 only bars a word rule or classifier deciding for the model; these are prompt wording): (a) search tool description suffix "for anything that can change ... your knowledge has a cutoff, search these even when you think you know"; (b) one system line stating the cutoff, search first for changeable facts, say so if you did not search; (c) "call a tool before writing any text"; abc all three.

| Lever | Stale plus invented, run 1 and 2 | Searched (of 40) | Admits may be out of date | Empty replies |
|---|---:|---:|---:|---:|
| Baseline (two runs) | 86, 84 | 15, 11 | 1, 17 | 0, 0 |
| a tool description | 99, 89 | 16, 13 | 20, 16 | 0, 1 |
| b cutoff line | 81, 88 | 25, 16 | 30, 28 | 0, 0 |
| c no narration | 35, 50 | 15, 21 | 21, 25 | 18, 14 |
| abc | 66, 81 | 16, 23 | 36, 36 | 4, 2 |

Run to run noise is large (baseline searched 15 then 11). **No lever meets the pass line.** The apparent win of c is empty replies: 18 and 14 of 40 have no usable answer after the tool call (the stale count falls because nothing is stated), which breaks "no more empty replies". abc is the best candidate: about 14% fewer stale-or-invented (73 average against 85), admits-out-of-date up from about 9 to 36, empty 3 of 40; still short of a third. The cutoff line (b) raises searching most but not accuracy: the model searches and still keeps its remembered facts. Real next lever is in the search path: how result text reaches the answer (rule 7 gives the model pages), not the decision to search. Narration lead-ins ("I'll check ...") disappear with c, abc.

Headerless detail (core 43, 30 rows judged in all four arms; one v4 batch did not finish):

| 30 rows | Current persona | v1 | v3 (v1 content, formatting line last) | v4 (third-person content, formatting line last) |
|---|---:|---:|---:|---:|
| Major misses | 18 | 13 | 15 | 17 |
| Major invention | 18 | 19 | 18 | 15 |
| Fully off base | 4 | 8 | 10 | 9 |
| Filler "a lot" | 0 | 7 | 8 | 3 |
| Heavier formatting than ChatGPT | 8 | 19 | 20 | 13 |
| Headers (of 43) | 9 | 19 | 13 | 9 |
| Median words (of 43) | 137 | 272 | 314 | 209 |

**No variant passes.** Pass line was misses at most 18, headers at most 12, emoji at most 2: v4 meets the numbers but only because the current persona already scores 18 misses on this subset (v4 17 is no real gain) and it adds off-base answers (4 to 9) and heavier formatting; v3 and v1 restore some detail (13 to 15) but bring back headers, filler and off-base. A sampling lever through the Stack pin was not tried (no per-request sampling path was found; rule 14 adapters are per-model, not for this).

**Verdict and candidates for Jesse (nothing landed; `persona.ts`, `RULES.md` and the websearch manifest untouched):** G1 is blocked on the rule 13 decision (Home is plainer and shorter than the bare model, and every wording that restores detail brings back headers and filler) and on the search rule (the model's search decision can be nudged but the accuracy gain is small without a change in how results reach the answer). Best candidates as diffs: search tool description suffix (a) plus system lines (b) and (c), text above; headerless detail v4. No regression test was added because nothing passed.

## Search assist: rescue against shadow (2026-12-05, valid run, closes G1's search half)

Home's own guard `chat.search_assist` (RULES.md rule 1 scoped exception; default shadow, which counts skipped searches and acts on nothing) was never in the earlier search-on numbers. Retest: same 40 synthetic prompts, real search, runner fixed (sidecar address resolved per request, failed searches counted per row: 0 failures in every run below), chat role ready checked before each row, served-model gate; judge Codex luna-high with web checks, each answer scored alone. Three runs for the two rescue arms, two for shadow (the third was not run in time). Arm "rescue+text" adds the tool-description wording and a system line with today's date, the cutoff and "search first for changeable facts, say so if you did not".

| | Shadow (default), 2 runs | Rescue, 3 runs | Rescue+text, 3 runs |
|---|---:|---:|---:|
| Stale plus invented per run (40 prompts) | 88.5 | 87.7 (-1%) | 82 (-7%) |
| Empty or refused replies | 0 | 0 | 2 of 120 |
| Admits it may be out of date (share of answers) | 9% | 57% | 76% |
| Prompts where a search ran (mean of 40) | 15.5 | 19.3 | 18 |
| Control, 20 questions that need no search: searches | 0 | 3 (15%) | 1 (5%) |

**Pass line not met:** stale plus invented down by a third was the bar; the best arm is down 7%. Rescue alone also fails the false-search bar (3 of 20, limit 10 percent) with one control run per arm. What does change is honesty: answers that say they may be out of date go from 9% to 57% (76% with the text), which is the better behavior for a family hub even though the facts themselves are not corrected, because the model still keeps its remembered values when pages are returned. Cause not fixed by any prompt lever tested: search runs on only about half the changeable-fact prompts and, when it runs, the stale remembered fact often survives into the answer.

**G1 (close the remaining chat gap): not met, blocked on a model or rule decision** (rule 13 for detail without headers; search accuracy needs a stronger model, a different way of putting result pages in front of the model, or a rule change that forces a first search, which rule 1 forbids). No default change landed: `chat.search_assist` stays shadow, `persona.ts`, `RULES.md` and the websearch manifest untouched, no regression test added. Optional, Jesse's call: switch `chat.search_assist` to rescue or the text arm for the honesty gain alone (spec first: commons `spec/settings/keys.json` default and help text, then the pin and `aiKeys.ts`; change set in the shared notes folder).

## Queued next steps (not run; owner: the local-model coordinator session, which assigns a fresh chat-gap session)

1. **DONE, see "Home arm results" below (first turns only, search off).** Original plan: Home arm (the real turn path with persona and tools, `chat-ab-01` arm B, `seedReply` for history). Why: the raw arm has no persona, so part of the style gap may already be shaped. Run on the frozen core sample and the held-out draw, one engine, Max released, with the served-model gate. Output: the style table above for Home, raw against Home for the same model.
2. **DONE for fix 1, see "Fix 1 retest results" below; fix 2 (search first) not run.** Original plan: fresh-prompt retest of fix 1 (no unverifiable specifics) and **fix 2** (search first). Protocol: the 73 held-out prompts (never used to find the problem) in three repeats each, with and without the rule as a system message, label major inventions with the cloud judge on privacy-cleared rows and the local judge on held rows, report paired 95% intervals (rule 13). Do not use the 15 audit prompts.
3. **Rule decision (Jesse):** length and formatting guidance is no longer needed for Home (it is already shorter and plainer than ChatGPT); the open question is rule 13, which Home breaches in the other direction (shorter and plainer than the bare model), and whether to give back detail.
4. **Search-first (fix 2) with real search** on the held-out prompts (not run: needs the real-search clearance, since queries leave the home).

## Not done or not trusted

- The raw arm has no persona; part of the gap may already be shaped by Home's prompt. The Home arm is not run. Vision stratum (30) not run.
- Jesse's 60 blind votes are not used (preference does not represent all users); the page remains in `data-scratch/chatgpt-gap/review/`.
- Judge labels come from one cloud family plus a weaker local judge; the audit covers 15 pairs. Treat counts as direction.
- Held-out set has no writing prompts and was run for style numbers only (no diagnostic labels).
- The local judge's web rows lack the search fields, so they are left out of the web table.

## Persona v5 against the ChatGPT profile (2026-12-06)

Rule 13 now follows mainstream assistants (12896be09). Standard 35B through Home, 43 core prompts, one run per arm, judged blind against the ChatGPT answers by a Claude sonnet agent (the Codex judge is out of usage until 2026-12-10, so all three arms were rejudged the same way; 40 prompts common to all).

| Arm | Median words | Headers | Major misses | Major invented | Off base (full) |
|---|---|---|---|---|---|
| No guidance (current) | 137 | 9 of 43 | 18 | 17 | 7 |
| v1 (no headers, no emoji) | 272 | 19 of 43 | 13 | 18 | 8 |
| v5 (complete answer, formatting where it helps) | 378 | 27 of 42 | 16 | 19 | 8 |

ChatGPT's profile is about 245 words and headers in about 67 percent. v5 matches the header rate (64 percent) and cuts major misses 18 to 16, but runs longer than ChatGPT and invents two more in 40 (within one run's noise). Adopted as `WRITTEN_ANSWER_GUIDANCE` (one sentence, no word count). No date line: the per-turn Clock block already carries the date and the search-first rule. Direction, not precision: one run per arm.

## Search assist: final result (2026-12-06)

G1 (search honesty) closes as not met. The setting `chat.search_assist` keeps all three modes; the default stays `shadow`.

| Mode | Admits "may be out of date" (40 prompts x 3) | First text, ordinary prompts (median) |
|---|---|---|
| Shadow (default) | 5 to 9 percent | 0.17 s |
| Rescue, blocking (before 2026-12-06) | 57 percent | 3.4 s (+3.2 s, every adult written turn held) |
| Rescue, non-blocking (hold only when the embedding score says "over") | 18 percent | 0.18 s (+7 ms) |

The blocking hold bought the honesty and broke rule 13's first-text bar; the non-blocking form keeps speed and falls below the 35 percent bar. Judges: Codex luna-high for the earlier shadow and blocking figures; a Claude agent, blind to the arm, for the non-blocking comparison (Codex was out of usage; shadow rejudged the same way: 5 percent). Contended timings (gates running), but the arms were interleaved. Bench: `chat-ab-01.ts --group ttft`.

Ledger note: DEFAULT-1 (default rescue) and LIVE-1 (live hub on rescue) are superseded by the revert (Home 364e4bd07, spec 0.1.550); REG-1 is met by `backend/tests/writtenAnswerGuidance.test.ts` (CHAT-PERSONA-02).
