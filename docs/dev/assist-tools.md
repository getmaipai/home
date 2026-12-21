---
title: Assistant tools for lists, reminders and alarms
description: How a spoken or typed list, reminder or alarm request reaches the engines, and how the model path will be switched on.
---

Design: `docs/plans/assistant-tools-lists-reminders-alarms-2026-10-30.md`. User page: `docs/user/lists-reminders-alarms.md`.

## Three layers

1. **Pattern floor.** Closed phrases in `backend/packages/remind/manifest.json` and `backend/packages/timer/manifest.json` (`routing.patterns`). They work without the model, so the engine-down path keeps working. This is all that is live for lists, reminders and alarms today.
2. **Folded prefixes.** A structured `action` is folded into the op text as a private prefix: `alarm:set:`, `alarm:cancel:`, `alarm:list:`, `reminder:cancel:`, `reminder:list:` (table `FOLDS` in `backend/src/lib/alarmCalls.ts`; list prefixes `list:add_items:` and `list:show_list:` in `remindInputs` in `backend/src/lib/plugins.ts`). The host reads the prefix back (`parseAlarmCall`) and runs the engine. The prefix is the host's own signal, so model or person text that starts with one is neutralized (`neutralizeReservedPrefix`, and the `list:` strip in `remindInputs`; `timerInputs` does the same for timer). Without that, wording alone could reach an engine and skip the brake and audit.
3. **Engines.** Lists: `backend/src/lib/lists.ts`. Alarms: `backend/src/lib/alarms.ts`, chat entry `backend/src/lib/alarmChat.ts`. Reminders: `backend/src/lib/reminderParsing.ts` and `scheduler.ts`. Receipts: `backend/src/lib/packageBlocks.ts` ("Reminder set for ...").

## Brake, audit, undo

Every write goes in this order:

1. `brakeFor` in `backend/src/lib/toolBrake.ts`, called from `backend/src/lib/turnMachine/nodes/policy.ts`. It returns do, ask or never from structured arguments (never from wording): the household setting, a delete or clear, more than 5 items (`BULK_THRESHOLD`), the age band, and whether the run read outside content. Ask reuses the `confirm_needed` card path.
2. `recordToolAudit` in `backend/src/lib/toolAudit.ts`: one row per decision, counts only, no list names or items.
3. `recordUndo` in `backend/src/lib/toolUndo.ts`: stores an inverse for reversible actions, valid 10 minutes. The route is `/api/tool-undo` (`backend/src/routes/toolUndo.ts`, mounted in `backend/src/app.ts`); `runUndo` checks owner, expiry and use.

The model's `undo` action (widened schema only, on `remind` and `timer`) folds to the private prefix `undo:last:` (reserved and neutralized like `alarm:` and `reminder:`). The host runs `undoLatest` in `backend/src/lib/toolUndo.ts`: the speaker's newest unexpired, unused `tool_undo` row, through `runUndo`, so it writes the text-free audit row and never reaches another person's row. `brakeFor` allows it for any known speaker (minors included) and still refuses an unknown one. Replies: "Undone." or "There is nothing to undo."

Settings keys `tools.remind.mode`, `tools.timer.mode` and `tools.lists.mode` are in `backend/src/settings/toolBrakeKeys.ts` (labels Reminder actions, Timer actions, List actions; default do).

## Turning on the model path

The model-chosen actions (free wording, move, copy, reorder, undo) are built but not offered. They turn on only when ASSIST-BENCH-01 passes: the CHAT-AB-01 tool-decision bench (`backend/scripts/bench/chat-ab-01.ts`) over about 120 utterances with paired 95% intervals on each chat model. The bench row flips the offer; the docs "Coming next" section moves into the main page in the same commit. Check `docs/BACKLOG.md` for the item's state before editing either page.

### Written approval rules (STEER-08)

A person can add a plain action rule through the assistant tool's `rule_set` action with `rule: "plain"` and `text` holding the person's words. `rules_list` displays the words with the stored decision; `rule_remove` removes a rule. The setting is person-scoped (`approvals.plain_rules`). Unreadable text is rejected with an example and is never saved as `other`. `plainRuleDecision` is the shared decision function and `actionCategories` is the one mapping from tool/package plus action to categories. `ask` adds a confirmation and `block` refuses; `allow` never bypasses role, permission, taint, destructive, bulk or other mandatory checks. An adult writing an ask never replaces a parent-required check with a self confirmation.

### Written approval rules (STEER-08)

The mapper recognizes purchasing, sending, deleting, changing and running effects across their concrete action names. This maps tool examples such as `lists.add`, `lists.delete_item`, `delete_list`, mail send, calendar change, and Code command to the same categories. The shared brake enforces lists, reminders, timers, house and Code; account mail and calendar write decisions also receive the parsed rules. Package and form policy consults the same decision function. Other confirmation paths that have their own entry points—device pairing, scheduled/background runs, robot approvals, computer grants, companion publishing, and person-click approval cards—must preserve their mandatory confirmation and parent requirements; their coverage is listed in `backend/tests/steerPlainRulesEveryPath.test.ts`.

A button the person presses on a screen is their own yes. A written ask may add a wait before an action; it cannot replace a parent requirement with self-confirmation or make an unknown speaker eligible to act. An unattended scheduled, background or errand action that needs the person waits for that person and never runs without them.
