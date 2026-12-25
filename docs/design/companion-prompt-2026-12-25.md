---
title: "One generated companion prompt for every surface, sized by measurement"
type: decision
audience: developer
status: proposed
date: 2026-12-25
---
Summary: one generator builds the cached prefix from typed fields: identity, character, conduct, surface and body. Bots get a body clause per declared capability from a table in commons `spec`. Fixed caps give way to measured per-block ceilings that fail the build. Written chat stays inside rule 14.

## Context

The audit of 2026-12-25 found the identity line says "private, self-hosted AI assistant", nothing forbids praise or echoing, and a tacked-on question is banned only for the "brief" dial. `capSection()` cuts text mid-sentence. `PROMPT_BUDGET_TOKENS` (1500 written, 1700 spoken) came from the size the prompts had on 2026-12-23, and `baseTokens` counts the cached prefix with the per-turn blocks, so a longer character prompt would trim memory, clock and room blocks.

Measured with `bun scripts/prompt-budget.ts` on 2026-12-25: the spoken prefix is about 775 tokens (identity 18, suffix 20, persona 314, information rules 327, naturalness 96). The largest per-turn tail is about 790 tokens (robot-see-me: 1561 total). The engine context is 40,960 tokens, so a 2,500 token prefix is 6 percent of it.

## Decision

**1. The generator.** `composeCompanionPrompt(input)` in `backend/src/lib/companionPrompt.ts` is the only code behind `stablePrefixParts()`. Input is typed: `persona`, `surface` (`bot`, `voice` or `written`), the assigned name, and `bodyClauses` (bots only). Blocks, in order: `identity` ("You are {name}." plus where it is, no "AI assistant"), `character` (dials, behavior lines, examples), `conduct` (fixed for every companion: no praise or reassurance, no echoing, opinions, questions only when needed with the curious dial allowing one, no repeats, the honesty lines of `INFORMATION_HANDLING_POLICY`, one honest sentence for "what are you", how to take being tested), `surface`, `body`. Per-turn conditionals (a reaction already spoken, a cut-in) stay in the tail (`VOICE_OPENER_NOTE`, `INTERRUPTED_GUIDANCE`). `VOICE-PREWARM-01` calls the same function through `buildStablePrefix`, and a test pins that.

**2. The body block and one vocabulary.** The commons `bot-host` `KNOWN` names become the single vocabulary. Commons `spec` gets `vocab/bot-capabilities.json`: per name, the `has` clause and the `lacks` clause (for example `camera`: "You can see the room. Say only what the camera look says." / "You cannot see the room."). New names `face_display` and `touch` are added to `KNOWN` first. Home's `mic`, `speaker`, `screen` and `no_vendor_login` stay as pairing flags, not clauses. Home learns capabilities from the state frame: `RobotState` gains an additive `capabilities` array, the bot sends its declared set, and Home merges it with `addDeviceCapability` and records that the robot has reported. A robot that has not reported gets no sensory clause and no "cannot" clause, because unknown is not absent. Reachy and StackChan get the same table. StackChan clauses are checked against its hardware reference (camera GC0308, head servos, ILI9342C screen, Si12T head touch, speaker and microphone codecs, all measured 2026-10-19); a clause is written only for a name the bot declares.

**3. Written chat and rule 14.** Rule 14 allows a written turn the typed 40-word block and no companion prose. So written chat gets: the new identity line, the existing suffix and answer guidance, and that block, with the name from typed fields. Nothing else changes without the owner. A rule change would be needed to give written chat the fixed conduct block (the same text for every companion, no companion free text). Draft wording, for the owner: "Third exception: while `chat.companion_tone` is on, a chat turn may carry one fixed conduct block, identical for every companion, of at most 250 words." PREFIX-CLASS-01 also measured policy prose in the written prefix as costly to quality, so any such block needs a bench result first. The spoken and bot character prose predates rule 14 (the spoken persona fragments are the designed fallback until EVAL-03); the architect is asked to confirm it stays.

**4. Limits from measurement.** The cached prefix has no fixed size cap. Each fixed block has a ceiling in a test, set at 1.25 times its measured size when it lands, and one sanity bound of 8,192 tokens (20 percent of context) for the whole prefix. The per-turn tail gets its own budget, `PROMPT_TAIL_BUDGET_TOKENS`: spoken 1,100 (largest measured 790), written 800 (largest measured 320). `baseTokens` stops counting the prefix. `capSection()` is deleted; a block over its ceiling throws in the generator and fails the tests. Free-text companion fields get schema maximums so the worst case is computable and tested.

**5. Holding lines.** `FIXED_HOLDING_LINES` ("One moment.", "Let me think about that.", "Give me a second.") are replaced by a pool of at least four short lines per speech flavor, said the way a person would ("Hang on.", "Hm, let me see."), never the same line twice in a row. The small-model prompt names the assistant-speak it must not write. The 4000 ms delay stays.

## Consequences

- A switch between companions or surfaces re-reads the prefix on one engine slot. Phase 4 measures that cost and proposes a slot change if it is bad; no engine setting is changed here.
- Home, commons `spec` and `bot-host` change in that order; bots pin the new tags later and nothing deploys to a robot.
- Guards fail the build: prefix byte identity, no silent truncation, banned phrasing, capability honesty, every bundled companion renders its own name and lines, and a reply bench.

## Alternatives we turned down

- One shared fixed prompt: breaks the owner's decisions 1, 3 and 4.
- Companion prose in written chat now: contradicts rule 14.
- A larger fixed budget: repeats the 2026-12-23 mistake of sizing from what exists.

## Supersedes

The `capSection()` caps and the fixed `PROMPT_BUDGET_TOKENS` sizing in [prompt budget](prompt-budget-2026-12-23.md) for the cached prefix; the three `FIXED_HOLDING_LINES`. Nothing else.

## Rule change requested (owner only, not landed)

The architect verdict of 2026-12-25 is NEEDS-RULE-CHANGE: rule 14 has no exception for spoken and bot turns, and the generator puts character, conduct, surface and body prose in their cached prefix. Draft wording for `RULES.md`, Chat turn, after the second exception:

> Third exception, spoken and bot turns: the cached prefix of a spoken or bot turn may carry one generated companion prompt, composed by one function from typed fields only (the companion's name, dials, behavior lines and example replies, the surface, and one clause per capability the robot declares). Fixed conduct text is the same for every companion. No gate loosens. Per-turn conditionals stay out of the prefix. Window rule 4 still reserves the prefix's real size.

Until the owner decides, the generator, body block and budget slices that touch the spoken prefix are held; the commons clause table, which changes no prompt, goes ahead.
