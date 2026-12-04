# Home turn prompt vs engine prefix cache (dev hub, --own, temporary adult chat, thinking off)

Setup: own dev hub (8830), Sage, POST /api/turn/stream with temporary:true, one request at a time, 10 turns in one conversation. Every turn was answered by the Standard model: local splash-1.7.5 Huihui-Qwen3.6-35B-A3B Q4_K_M (no Max lease). Nothing on 3000 or 8787 was touched; hub stopped afterwards. Raw NDJSON: t1..t10.ndjson in the scratchpad.

## Per-turn table (from done.stats)

| Turn | TTFT ms | Total ms | Prompt tok | Cached tok | Cache % | Prefix diff (Home's own comparePrompt) |
|---|---|---|---|---|---|---|
| 1 | 951 | 1550 | 6282 | 6272 | 99.8 | first request (cache warm from an earlier identical probe) |
| 2 | 1577 | 2988 | 6408 | 5792 | 90.4 | message 1 (user), shared 18062 of 20604 chars |
| 3 | 1231 | 1658 | 6716 | 5792 | 86.2 | message 3 (user) |
| 4 | 1010 | 1354 | 6807 | 5792 | 85.1 | message 5 (user) |
| 5 | 1381 | 1517 | 6881 | 5792 | 84.2 | message 7 (user) |
| 6 | 995 | 1982 | 6914 | 5792 | 83.8 | message 9 (user) |
| 7 | 1378 | 2023 | 7091 | 5792 | 81.7 | message 11 (user) |
| 8 | 1443 | 1736 | 7237 | 5792 | 80.0 | message 13 (user) |
| 9 | 1150 | 1509 | 7304 | 5792 | 79.3 | message 15 (user) |
| 10 | 1427 | 1711 | 7385 | 5792 | 78.4 | message 17 (user) |

(An earlier first probe of the same question showed 4096 cached of 6282, a cold start.)

Reading: cached tokens are flat at 5792 from turn 2 on. Prompt grows 100 to 300 tokens per turn, all of it re-prefilled. The Home-side diff always names the previous turn's user message: each turn, the message that was last turn's final user message is no longer the same bytes. The cost grows with conversation length: uncached tokens go 616 (turn 2) to 1593 (turn 10). Replies are short here, so TTFT stayed near 1.0 to 1.6 s; it would climb with longer windows.

## Prompt layout (read from backend/src/lib/turnMachine/messages.ts, contextToMessages)

Order sent to the engine, by chat template: tools, then messages.
1. tools JSON: 16 tools, 17,839 chars (about 89% of the 20k-char request). Stable.
2. message 0, system: buildStablePrefix(persona), language line, stable context lines (profile, roster, project). Stable per actor and household. Tools plus this message is about 18.06k chars, matching the 5792 cached tokens.
3. window messages: replayed user/assistant turns, as stored (the user's raw words only).
4. final user message: "Context for this turn" block with volatile parts, then the raw words. Volatile parts, in order: memory block, "Earlier conversation records", "Other labelled context" (tool and page items), "Clock:" (full date plus time to the minute, `datesText` in nodes/context.ts, plus a long static paragraph and household place), "Opening this conversation", "How to answer this one:" plan line, then "The person's words:".

## Earliest changing element

The final user message of the previous turn. When it becomes history, the window replays it as the raw words only, without the "Context for this turn..." wrapper (memory, clock, plan line). So on the next request that message's bytes differ from what the engine cached, at the first character ("Context for this turn" vs the bare question). The stable prefix ends exactly where the window begins: tools plus system, 5792 tokens (about 18.06k chars). Everything after it is re-prefilled every turn, even though it is conversation history that never changes.

The design comment in messages.ts says the volatile block was moved behind the window to make a real prefix. That works for the system part, but not for the window itself, because the volatile wrapper is on the current final message and disappears from history.

Volatile items also include the clock to the minute, so even if the wrapper were kept verbatim it would change each minute.

## Smallest change to make the prompt append-only (not made)

Make a finished turn replay exactly as it was sent: store the rendered final user message (wrapper plus words) for each finished turn, or render the wrapper into the window replay from the stored context of that turn, and use it when that message becomes history. Then turn N+1 is turn N plus the assistant reply plus a new user message, and the shared prefix grows each turn.

Cost to consider: stored wrappers add the memory, clock and plan text to every old turn (about 1.5k chars each here), so the window gets larger. The alternative that avoids the growth is to move the volatile block out of the user message entirely and put it in a trailing system or user message after the final user words (still volatile, always the last thing, always rebuilt), and keep each user message as raw words in history and in the live turn. Then the replayed history equals what was sent, with only the trailing block re-prefilled. This needs care with the CHAT-LATE-SYSTEM-01 verdict, which places the context before the words.

Secondary: the clock to the minute should be rounded to the day for the history copy (or kept only in the trailing block), and tools (89% of the prompt) already sit in the stable prefix, so no change is needed there.

## Caveats

- Only one conversation, short replies, no memory items and no tool calls fired, so the volatile wrapper was small. With memory matches or search results it would be larger and the loss bigger.
- Turn 1 reuse (6272) came from my earlier identical probe, not from a warm conversation.
- I did not read the raw request body; the diff label and shared_chars come from Home's own promptPrefix.ts comparison, and the wrapper layout from the code.
