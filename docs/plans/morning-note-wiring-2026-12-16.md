# Morning note wiring (MN1, MN2 switch)

Summary: the morning note (BRIEF-READONLY-01) gets its scheduler. It ships dark: nothing runs until the household model is marked `background_turns`. One gate changes, narrowly.

## What runs
- A per-person setting `brief.morning.enabled` (default off) and `brief.morning.time` (default 07:00, household zone). Adults only (`briefPersonAllowed`); a teen or child never sees the row and never gets a note.
- The proactive scheduler (`lib/accounts/proactiveScheduler.ts`) holds one check per switched-on adult. The check runs the brief once per local date at or after the chosen time; the date is stored before the turn starts, so a restart never runs it twice.
- The check calls `runReadonlyBrief` with real dependencies: its own conversation, both taint bits set first, one `runTurnNext` turn with `background`, one in-app notice, never Telegram. `modelAllowsBackgroundTurns()` false: nothing runs and no conversation is made.
- `nothing_new` sends nothing.

## The gate that changes
`backgroundToolDecision` refuses `mail` and `calendar` today: they are not on the read list, and a granted tool is refused on a tainted run. A brief is tainted from its first turn.
- Add one input, `readonlyBrief: boolean`, true only when the turn's run object is marked by `markReadonlyBrief`.
- When true and the band is adult, `mail` and `calendar` are allowed even when tainted. Every other tool stays as today, and every other background turn is unchanged.
- The tool-level lock stays: `runMailTool` and `runCalendarTool` refuse anything but search, read, list and free on a marked run.
- The mark is made inside the turn from an option only the brief passes (`background.readonlyBrief`); no route or client can set it.

## Failing-first tests
1. A marked brief run reads mail; `send`, `draft`, `add`, `remove` are refused.
2. A marked run cannot call `websearch`-external writers, `home`, `remember`, or schedules.
3. An ordinary tainted background turn still cannot call `mail`.
4. A teen band marked run is refused.
5. A fake clock at 07:00 runs one brief; at 07:01 none; after a restart that day none; flag false: none.
