# Prompt part order literal the rule-budget lint counts (2026-12-25)

Status: architect APPROVED 2026-12-25. This record names one literal in the turn machine so the rule-budget lint (U0b) can mark it. It changes no rule in `docs/design/RULES.md` and adds no behavior.

## `prompt.part_order`

`messages.ts` holds `PROMPT_PART_ORDER`, the order of the parts of a turn prompt (OPS-12): system prefix, replayed window, memory, other labelled context, clock, plan line, the person's words. The lint reads it as a word list because it is a frozen array of strings.

It is a structural constant, not a rule over the household's words. It matches no text, decides no search or tool, and gates nothing. It documents the layout that `assembleTurnPrompt` builds and that `backend/tests/ops-12-prompt-prefix.test.ts` measures: everything up to the replayed window is the cacheable prefix, and the volatile parts follow it. Naming it keeps the lint at a baseline of 0 without raising it.
