---
title: "Work status records"
type: explanation
audience: developer
---

# Work status records

One read shape, `work-status`, says where a piece of work stands: its goal, what needs the viewer, its tasks, its
helpers and its results. The hub computes it from records it already owns. This note covers the records and the read
functions only. No screen, button, dot or route changes with it.

## What it is

- A spec shape in `commons/spec` (`work-status`, `work-status-step`), additive.
- One supplier per kind of work, `backend/src/lib/workStatus/<kind>.ts`, and a registry in `index.ts`. First three:
  chat, media job, background project.
- The coding session record gains optional `goal` and `plan`, and the tests stamp gains `at` and `tree`. The tool part
  gains `task_id`, so a command lists under the task that was running when it started.
- The plan has one writer, `lib/codingPlan.ts` `acceptPlan()`, called from the coding bridge. Turn end, Stop, the
  watchdog and startup set a `running` item back to `pending`.

A command belongs to the item marked running when it started. The local coder's to-do tool reports only done or not
done, so for its plans the command goes under the first open item. That sets a link only, never a state.

A read carries 50 tasks at most, filtered to left, done or all. Its counts and groups cover every task in the record. A
goal, task or helper may carry `about`, one sentence written when the item is made and redacted like its label.

## Rules it keeps

- Status is computed from records. There is no model call, no new status table and no new poll. Roll-ups are derived at
  read time and never stored.
- Task states are the agent's claim. A result row comes only from a fact the hub observed: a turn ended, a file exists,
  a job record says done.
- Every supplier returns the viewer's own work only (rule 6a). A locked or adult-only item is left out, a child gets the
  child-safe label, a guest, robot or API key session gets nothing.
- Where it is shown is set by the RULES.md S6 row "The plan and progress of one piece of work" (Owner-approved
  2026-12-30). Whatever draws it reads this function and computes nothing itself.
- The words for a job's state and the rule for which parked ask waits on a person each live in one function that the
  existing Activity list and the supplier both call.

## Reuse check

Nothing prebuilt holds this: it is a read over this hub's own tables. It reuses the job records and Activity's
visibility rules, the project step states from the spec `project` shape, the chat's `pending_ask`, the artifacts table
and the coding session row. A task-tracking library or service would be a second store of the same facts.

## Supersedes

The 2026-10-06 removal of an activity button from chat's header (ACTIVITY-01d), for the Progress button only.
For the coding plan only: the session record's `plan` becomes the authority, and the `plan` part in the transcript is a
snapshot written from `acceptPlan()`. Logs of `plan_update` carry ids and counts only (rule 6a). Nothing else.
