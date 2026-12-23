# Prompt budget and context modules (PROMPT-BUDGET-01)

Design log. Optional prompt blocks register as modules in `backend/src/lib/turnMachine/promptModules.ts`: an `applies(intent)` predicate, a priority, a protected flag, and an optional `dependsOn`. One assembler (`assembleTurnPrompt` in `messages.ts`) keeps the modules that apply, then trims the lowest priority ones when the surface budget (`PROMPT_BUDGET_TOKENS`) is over. Safety, topic, scene and speaker blocks are never registered as droppable.

Measure with `cd backend && bun scripts/prompt-budget.ts [scenario]`: eight turns, per-block estimate (characters over four). Tests: `backend/tests/promptBudget.test.ts`.

To add a block: add an entry to `CONTEXT_ITEM_MODULES` (an item id) or `INSTRUCTION_MODULES` (a paragraph that explains an item), write one short rule with one example, and prefer a code check over prompt text where one exists.

Not changed, needs an architect ruling: the cached system prefix (information rules 327 and naturalness 96 tokens on every spoken turn). Moving them breaks prefix-cache identity and they hold honesty rules, so they stay until a ruling.
