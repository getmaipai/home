# Cancel and list my own alarms and reminders

## What and why

The alarm package can only set an alarm or reminder. People also need to ask "what alarms do I have?" and to cancel one ("cancel the reminder to call <name>", "cancel my alarm at 6:30"). Make the one alarm tool do three things: set, list and cancel. The reply for list and cancel uses the same schedule card the set reply already uses; do not add a new store for receipts.

## Behaviour to reach

- The tool takes an `action` of `set`, `list` or `cancel`, plus the `expression` text. Setting an alarm keeps working as before when the action is `set`.
- List shows only the asking person's own pending alarms and reminders. Another person's rows (a child's, or a row a parent made for themselves) never show in someone else's list.
- Cancel removes the one pending job that matches what the person said (a time like "6:30" or a words match on the task). A cancelled job never fires and sends no notification.
- If the thing already fired, cancel says there is nothing to cancel.
- If the words match more than one pending job, cancel asks which one and cancels nothing.
- Task text never appears in logs while setting, listing, cancelling or firing.
- The spoken command patterns for "what alarms do I have", "what reminders do I have" and "cancel the reminder to ..." are recognised by the command step of the turn. A speaker who is not identified (a robot turn with no speaker evidence) cannot list or cancel, so those phrases do not match for them.

The test file shows the exact calls, reply wording to match and the fixtures. Read it first.

## Files most likely involved

- `backend/packages/alarm/manifest.json`
- `backend/packages/alarm/recipe.json`
- `backend/src/lib/packageBlocks.ts`
- `backend/src/lib/packageHost.ts`
- `backend/src/lib/turnMachine/nodes/commands.ts`

(`backend/packages/alarm/tests/smoke.json` is a test fixture already updated for the new `action` input.)

## Make this pass

```
cd backend && bun test tests/alarm.test.ts
```

Do not edit the test file or the smoke fixture.
