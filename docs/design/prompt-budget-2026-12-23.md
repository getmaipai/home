# Prompt budget and context modules (PROMPT-BUDGET-01)

Design log. Optional prompt blocks register as modules in `backend/src/lib/turnMachine/promptModules.ts`: an `applies(intent)` predicate, a priority, a protected flag, and an optional `dependsOn`. One assembler (`assembleTurnPrompt` in `messages.ts`) keeps the modules that apply, then trims the lowest priority ones when the surface budget (`PROMPT_BUDGET_TOKENS`) is over. Safety, topic, scene and speaker blocks are never registered as droppable.

Measure with `cd backend && bun scripts/prompt-budget.ts [scenario]`: eight turns, per-block estimate (characters over four). Tests: `backend/tests/promptBudget.test.ts`.

To add a block: add an entry to `CONTEXT_ITEM_MODULES` (an item id) or `INSTRUCTION_MODULES` (a paragraph that explains an item), write one short rule with one example, and prefer a code check over prompt text where one exists.

Not changed, needs an architect ruling: the cached system prefix (information rules 327 and naturalness 96 tokens on every spoken turn). Moving them breaks prefix-cache identity and they hold honesty rules, so they stay until a ruling.

## One door (ASM-01, 2026-12-23)

`tests/promptOneDoor.test.ts` counts message literals (`role: "system"|"user", content:`) in `turnMachine/` outside `messages.ts` and `promptModules.ts`. The counts are a ratchet: a higher count or a new file fails, and a removal lowers the number. The caption reaches the prompt once: when the camera look is sent, the self facts block leaves out its `scene` line (the output check still reads the full facts). A bare yes or goodbye leaves out remembered facts, the clock and the room line, so a spoken confirmation's tail is 300 tokens or less. Cached core on spoken is 775 tokens against a 700 target: trimming it needs the persona bench first (BAKE-01).

## Tail budget (COMPANION-PROMPT-01, 2026-12-25)

`PROMPT_TAIL_BUDGET_TOKENS` (spoken 1100, written 800) replaced the single `PROMPT_BUDGET_TOKENS` (1700, 1500). It counts only the per-turn blocks after the cached system prefix; the largest measured tail was 790 tokens spoken and 320 written. The prefix has its own measured block ceilings, so a longer character prompt never drops a memory, clock or room block, and the history window is still sized from the engine's count of the whole prompt (rule 4). Why: [companion prompt](companion-prompt-2026-12-25.md).
