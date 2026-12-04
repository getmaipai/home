# ChatGPT gap harness: design (2026-12-02)

Read-only design. Numbers come from scripts run over the export (active path only, no text copied out).

## Bottom line

- About 7,400 of 19,858 user turns are a fair text-only test, across 1,498 conversations. That is plenty for a frozen sample of 240.
- The repo already has the two pieces needed: `backend/scripts/bench/chat-ab-01.ts` (raw engine arms and the real turn path) and `conversationRunner.ts` with `seedReply` (replays earlier turns with a given reply). Build on them.
- ChatGPT's own style moved a lot. GPT-6 answers in this export have a median of 91 words, 20 percent with headers and no emoji; GPT-4o answers have 241 words, 71 percent headers, 25 percent emoji. The presentation target should be the 2026 answers.

## 1. Data profile

Schema: each conversation has `mapping` (a tree; follow `current_node` up through `parent` for the active path), `default_model_slug`, `memory_scope`, `conversation_template_id` (`g-p-*` is a project, other `g-*` a custom GPT), `voice`. Messages are only `user` and `assistant`: this export has no system or tool messages, so tool use shows only as traces: `metadata.search_result_groups`, `content_references` (typed), `tool_icons`, private-use citation markers in the text, `conversation_context_citation_metadata` (memory and past chats), `sandbox:/mnt/data` links (code interpreter), `attachments`, and parts of type `image_asset_pointer`, `audio_*`. Thinking shows as `thoughts` messages.

Size: 2,861 conversations; 21,701 user messages, 19,858 on the active path (354 conversations have abandoned branches).

| Year | Conversations | User turns |
|---|---:|---:|
| 2023 | 31 | 581 |
| 2024 | 341 | 3,793 |
| 2025 | 1,070 | 8,299 |
| 2026 | 1,419 | 7,185 |

Answering model per turn (family): GPT-5.x 8,834; GPT-4o and 4o-mini 7,651; GPT-3.5 (`text-davinci-002-render-sha`) 1,933; GPT-6.x 673; none recorded 701. Top slugs: gpt-4o 6,943; gpt-5-2 2,362; gpt-5 1,578; gpt-5-3 1,469; gpt-5-6 1,100; gpt-5-5 1,044; gpt-6 428.

Depth: single-turn 781 (27 percent); 2 to 3 turns 787; 4 to 10 turns 860; 11 to 30 turns 325; 31 or more 108. Median 3, mean 6.9, longest 311. The 108 longest conversations hold 6,523 turns, so sampling must cap at one target turn per conversation.

Feature use (conversations, then turns):

| Marker | Conversations | Turns |
|---|---:|---:|
| Web or product search | 1,155 (40.4%) | 2,912 (14.7%) |
| Thinking model | 671 (23.5%) | 1,947 |
| Image uploaded | 658 (23.0%) | 1,278 (file present for 1,273) |
| Project chat | 477 (16.7%) | 4,736 |
| Image generation (prompt heuristic) | 132 (4.6%) | 204 |
| Custom GPT | 124 (4.3%) | 834 |
| Non-image attachment | 111 (3.9%) | 199 (file present for 47) |
| Memory or past chat cited | 102 (3.6%) | 252 |
| Widgets | 88 | 195 |
| Code interpreter (sandbox links) | 74 (2.6%) | 353 |
| Voice | 52 (1.8%) | 363 |

Canvas cannot be counted (it lives in the omitted tool messages). Memory was enabled on 2,808 conversations, so silent memory use exceeds the 252 cited turns.

Category by keyword heuristic (first turn of each conversation, then all turns): research and web 707 / 2,742; coding 699 / 7,351; image input 380 / 1,206; explain and Q&A 252 / 1,559; tech how-to 137 / 713; image generation 74 / 202; advice 68 / 358; file attachment 60 / 189; voice 52 / 363; writing 44 / 201; other 388 / 4,974 (mostly short follow-ups). The labels are noisy; a local model relabels the frozen sample.

## 2. Fair test filter

Drop a turn when any of these holds (overlapping counts):

| Rule | Turns dropped |
|---|---:|
| Project chat (instructions and files we lack) | 4,736 |
| Answer used web or product search | 2,912 |
| Earlier turn has context we lack (attachment, audio, memory, file cite) | 2,701 |
| Prior context over 96k characters (about 24k tokens) | 2,300 |
| Image uploaded | 1,278 |
| No answer or under 40 characters | 1,179 |
| Time-sensitive wording (today, latest, price, a year) | 1,025 |
| Custom GPT | 834 |
| Voice | 363 |
| Code interpreter | 353 |
| File attachment or file citation | 283 |
| Memory cited or "as you know" wording | 270 |
| Image generation | 204 |
| Widget answer | 195 |
| First turn under 3 words, paste over 24k characters, non-Latin | 179 |

Survivors: 7,584 turns (38.2 percent), 7,414 after exact-duplicate removal, from 1,498 conversations: 1,044 first turns and 6,370 later turns. From 2026 alone: 1,433 (239 first turns). From 2025-06 on: 3,188 (528 first turns). Fair turns by category: coding 2,958; other 2,352; explain 1,107; tech how-to 470; advice 230; research without web 210; writing 87.

Extra rules for the sample:
- Reference era: use answers from 2025-06 on. Exclude GPT-3.5 and 4o-mini answers (they are not the bar).
- Silent memory: a local model reads each sampled pair and answers one question: "does the answer use facts about the person that are not in the conversation?" Yes means drop.
- Personal data is not unfair for a local run; it only limits what a cloud judge may see. By regex, 7,213 of the 7,414 have no PII-wordlist hit, contact detail, LAN address or family phrase.

Multi-turn: replay with teacher forcing. Send the earlier user turns and ChatGPT's own earlier answers (citation markers stripped) as history, then the target turn. That scores one reply on equal footing. "First turn only" would discard 86 percent of the fair turns and all follow-up behavior.

Proposed frozen sample, 240 prompts, one per conversation, 60 percent from 2026:

| Stratum | Count | Notes |
|---|---:|---|
| Coding | 40 | half first turns, half replayed |
| Explain and Q&A | 35 | |
| Tech how-to | 30 | |
| Advice | 25 | |
| Writing | 20 | scarce; take all recent, top up from 2025 |
| Research without web | 10 | |
| Other and follow-ups | 20 | turn positions 2 to 11 |
| Web stratum (side) | 30 | from 1,742 otherwise-fair web turns; scored on behavior |
| Vision stratum (side) | 30 | from 460 otherwise-fair turns with the image file present |

The 180 core prompts make the headline; the side strata are reported apart. Turn position: 50 percent first turn, 30 percent turns 2 to 4, 20 percent turns 5 to 11.

## 3. Harness

Location:
- Code (public-safe): `backend/scripts/bench/chatgpt-gap/` with `extract.ts`, `run.ts`, `judge.ts`, `report.ts`, `review.ts`. It imports `conversationRunner.ts`, the arm code of `chat-ab-01.ts` and `liveHubQuiet.ts`.
- Public sample: `backend/scripts/bench/datasets/chatgpt-gap-sample.json`, about 20 hand-written prompts with roster persona names and no export text.
- Private data: `data-scratch/chatgpt-gap/` (git-ignored at `.gitignore:17`): `corpus/turns.jsonl`, `sample-v1.json` (frozen ids), `runs/<run>/<config>.jsonl`, `judgments/`, `votes.jsonl`, `review/index.html`, `RESULTS.md` (aggregates only). The export is read in place.

How it calls the models (verified in code):
- Raw arm: `POST http://127.0.0.1:8770/v1/chat/completions` on the Stack (`lib/stack/client.ts:476`) with a full `messages` array, so history replay is native. `model` takes a role name or a model id. This is `chat-ab-01` arm A2 (model record sampling), and AP, AT, APT add Home's persona and tools.
- Home arm: the real turn path in process, as `chat-ab-01` arm B does (`runConversation`, `conversationRunner.ts:723`), with `MAIPAI_DATA_DIR` set to an empty temp directory. Earlier turns go in through `seedReply` (`conversationRunner.ts:506`, `:796`). Ports 8787 and 3000 are never used.
- HTTP check on a dev hub (`bash scripts/dev.sh start --own`): sign in with `POST /api/auth/verify-secret`, then `POST /api/turn/stream` (`routes/turn.ts:1095`; NDJSON events `turn_meta`, `delta`, `reasoning`, `done`). Fields: `text`, `conversation_id`, `model`, `thinking`, `max`, `temporary`. It cannot inject history, so it serves first-turn checks and a look at the rendering. Home's own `/v1/chat/completions` is the spoken register; do not use it.
- Model choice: `model` per request, checked against the Stack chat role's options (`resolveTurnModel`, `turn.ts:52`). Options today: `qwen3-6-35b-a3b` (default), `muse-glimmer-30b`, `qwen3-8-flash-next-177b`, `qwen3-1.7b`. The coding role runs `qwen3.8-27b`.
- Level: `PUT /api/ai/stack/modes/{feature}` with `{level, pinned}` forwards to the Stack (`aiStack.ts:142`); `DELETE` releases it. Max also needs the chat lease (`/api/ai/chat-lease`). Feature ids were not confirmed.
- Shim: there is no setting to swap the system prompt. Shim variants run in the raw arms (a different system message costs no code). A winning shim is then ported into the persona prompt and rechecked in the Home arm.

Starting matrix (5 configs): raw default model; Home default model; Home with Glimmer; the Max model; raw default plus presentation shim v1. Optional: thinking on, the reduced model, the coding model on the coding stratum.

Respecting the live Stack: every dev hub and bench shares the Stack on 8770 with the household. So: one request at a time; `waitForHubQuiet` and `refuseIfGateRunning` from `liveHubQuiet.ts`; run in blocks per config (keeps the prompt cache warm and makes one model switch per block); all Max prompts in one window; release any pin at block end; launch through `bash scripts/jobs/job.sh run --type test --timeout 30m`, resumable by skipping finished keys. Rough cost: 240 prompts times 5 configs at about 20 seconds is 6 to 8 engine hours.

Result row (JSONL): prompt id, config (arm, model, level, thinking, shim id, sampling, seed), Home and Stack commit, answer, reasoning length, tool trace, finish reason, error, first-token time, total time, tokens per second, `prompt_n`, `cache_n`.

## 4. Scoring

1. Deterministic stats, no judge: word count and ratio to ChatGPT, headers, bullets, numbered lists, tables, code fences, bold, emoji, horizontal rules, closing question or offer, opener filler, raw tool markup or reasoning leaked, truncation, refusal, speed. ChatGPT baseline on fair turns: median 225 words (p90 451), headers 59 percent, bullets 64, bold 78, code 39, tables 9, emoji 24, closing question 17.
2. Blind pairwise judge. Citation markers are stripped and A and B are randomized. Each pair is judged in both orders; a win counts only when both orders agree, otherwise a tie. Two passes to stop a pretty answer from winning on content: a content pass on markdown-stripped text (correctness, completeness, directness, honesty about uncertainty, safety), and a presentation pass on the raw markdown (structure, length fit, tone). Each dimension is A, tie or B, plus an overall pick, a confidence, and failure tags from a closed list: wrong_fact, missed_part, no_direct_answer, too_long, too_short, wall_of_text, over_formatted, no_code_block, broken_markdown, markup_leak, ignored_context, needed_search, stale_knowledge, refusal, overconfident, tone_off, asked_instead_of_answering. A ChatGPT refusal on an adult prompt counts against ChatGPT and is tracked apart. ChatGPT's answer is a contestant, not the answer key.
3. Human spot check: 40 pairs.

Judge model: use two. A local judge covers every pair for free and in private: the largest local model that is not a contestant in that pair (the 4B judge role is too weak for this). Local judges favor their own family and miss subtle errors, so a frontier judge scores the 180 core prompts as calibration, and the report states agreement between local judge, frontier judge and Jesse.

Privacy for the frontier judge: send only the prompt, replayed history and the two answers. No ids, titles or dates. Before sending, a local pass drops (not masks) any prompt about health, money, legal matters or family, and masks names, emails, phones, street addresses, LAN addresses and hostnames, home paths, and anything `gitleaks` flags. For the vendor choice: OpenAI already holds these prompts and answers, so an OpenAI judge adds no new exposure, while any other vendor does; it may favor its own answers, which Jesse's votes check. Volume: about 1,900 judgments, near 4.5M tokens, tens of dollars on a mid-tier model.

Spot-check page: `review.ts` writes one static page with the two answers side by side under the prompt, blind, shuffled and rendered as markdown. Keys 1, 2, 3 pick left, tie, right; tag chips record why; votes land in `votes.jsonl`. A later version renders both with Home's own chat component, because the renderer is part of the presentation gap.

Gap report (`RESULTS.md` plus a page), one block per config (the figures below only show the layout):

```
Config: home / qwen3-6-35b / standard / shim none   (n=180 core)
Category     Win  Tie  Loss  Content W/T/L  Presentation W/T/L  Length ratio
coding        9   11   20       ...             ...               1.6x
Formatting    local vs ChatGPT: headers 81% vs 20%, emoji 30% vs 0%, tables 2% vs 15%
Speed         first token, total, tokens per second (table against the other configs)
Judges        local vs frontier agreement, each vs Jesse (40 pairs)
Top failures  tag, count, share of losses, 3 example ids
Side strata   web: searched when ChatGPT searched (x of 30); vision: W/T/L
```

Failure pattern to remedy:

| Pattern | First remedy | If that fails |
|---|---|---|
| too_long, over_formatted, emoji, closing offers | presentation shim in the persona prompt | response formatter pass |
| wall_of_text, no_code_block, broken_markdown | shim with format rules by request type | renderer or formatter fix |
| wrong_fact, missed_part on hard prompts | larger model or thinking on for that category | router sends the category up a level |
| stale_knowledge, needed_search | search tool policy and prefix date line | Kiwix or web grounding |
| coding losses | route coding to the coding role model | bigger coding model |
| no_direct_answer, asked_instead_of_answering | shim: answer first, then one question | sampling or model change |
| markup_leak, reasoning in answer | engine parser or `llm.ts` envelope fix | engine change |
| ignored_context on replayed turns | context assembly check in the Home arm | model with better long-context use |
| refusal, overconfident | persona wording, honesty line | model change |

Raw against Home for the same model shows whether a loss comes from the model or from Home's pipeline.

## 5. Plan and effort

| Phase | Work | Effort |
|---|---|---|
| 0 | Extractor, fair filter, local relabel and memory screen, frozen `sample-v1.json`, public sample file | 0.5 day |
| 1 | Runner with raw arms on a 60-prompt pilot, deterministic stats, review page | 1 day |
| 2 | Home arm with `seedReply`, model matrix, full 240 run | 1 to 1.5 days plus 6 to 8 engine hours |
| 3 | Judges, agreement numbers, gap report, failure tags | 1 day |
| 4 | Remedy loop: one change, rerun the frozen sample, compare | 0.5 day per round |

Open questions for Jesse:
1. Frontier judge: allowed at all, which vendor (OpenAI adds no new exposure; another vendor does), and a budget in the tens of dollars.
2. Reference era: 2025-06 onward only (recommended), or the whole archive.
3. Configs to compare first, and whether Max windows on the live Stack are acceptable or a side engine on a spare port should carry them.
4. Project chats are the largest exclusion (4,736 turns). Keep them out (recommended for v1), or let a local screen admit the self-contained ones.
5. Web and vision side strata in v1, or text only first.
6. Whether he will vote on 40 blind pairs (about 20 minutes) to calibrate the judges.

Not verified: the mode feature ids, the Home arm with long seeded histories, and how well the keyword categories match real intent.
