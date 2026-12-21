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

A person can add a plain action rule through the assistant tool's `rule_set` action with `rule: "plain"`, `goal` naming the action, `text` holding the person's words and `value` set to `allow`, `ask` or `block`. `rules_list` displays the words with the stored decision; `rule_remove` with `value` equal to the action removes it. The setting is person-scoped (`approvals.plain_rules`). The tool brake reads these rules for reminder, timer and list actions: `ask` adds a confirmation, `block` refuses, and `allow` never bypasses role, permission, taint, destructive, bulk or other mandatory checks. A required confirmation still asks regardless of an `allow` rule.

### Written approval rules (STEER-08)

A person may save a sentence through the `assistant` settings-by-chat tool (`rule_set`, rule `plain`). Home deterministically maps a small set of action words (buy/purchase, send/email, delete/remove, change/edit/update, run/execute) to an action and derives allow, ask or block from explicit wording. Anything unclear is stored as an ask rule for `other`; the parser never infers allow from an unfamiliar sentence. Rules are person scoped in `approvals.plain_rules`; the approvals settings page lists the original words and offers removal.

Enforcement currently reaches the assistant settings tool and the shared tool brake used by reminder, timer, list, smart-home and Code actions. A block refuses; an ask adds an approval where that action has a confirmation path; allow is advisory and never bypasses an existing confirmation, role/surface gate, grant, taint check or mandatory click. Child and teen baseline tool behavior is unchanged by allow, unknown speakers remain refused, and household destructive list actions remain parent-only. Existing independent confirmation systems (account write plans, forms/packages, device pairing, scheduled/background work, robot approvals, computer grants, companion publishing approvals and direct HTTP settings operations) keep their own authorization and confirmation decisions; written rules are not consulted there yet. They must not treat allow as authorization or skip a required confirmation.
