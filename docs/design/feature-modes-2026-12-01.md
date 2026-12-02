# Feature modes and pins: the Stack owns them, Home shows and edits them (MODES-01)

Status: proposed 2026-12-01, decided by Jesse in conversation the same day, not built. Extends
[resource-tiers-2026-10-27.md](resource-tiers-2026-10-27.md) and [max-chat-lease-2026-10-31.md](max-chat-lease-2026-10-31.md).
Stack work lives in `getmaipai/stack`; Home work lives here.

## The problem

On 2026-12-01 the Stack sat in coding mode after a coding session ended. The Max lease is held in Home's memory
(`backend/src/lib/chatLease.ts`), the Stack only accepts a mode change that carries Home's token, and the Stack mode
(`/stack/v1/coding/mode`) is one switch for one feature. Nobody could see why it stayed up, and nobody could end it
without going through Home. Two places held the answer and they disagreed.

## Decisions (Jesse, 2026-12-01)

1. **The Stack owns every feature's mode.** One record per feature, kept by the Stack. Home never keeps its own copy.
2. **Max can be set for any feature** (chat, coding, picture, image, music), not only chat and coding. Each feature declares which modes it has.
3. **The Stack has its own controls**: an operator page and a command line, both using an operator credential, not Home's token.
4. **Home shows and edits the same records**, the way Models works: Settings, Stack, Modes. Home reads the Stack's rows and sends changes through its existing token.
5. **Each feature has its own idle timer**, and a manual release always wins.
6. **Only an admin changes a mode.** The person holding Max can no longer release it themselves; they stop using it and the timer ends it. This replaces today's "holder or admin" rule on `DELETE /api/ai/chat-lease`.

## Levels and pins (Jesse, 2026-12-02)

The first build knew only Normal and Max. Jesse's correction: this is pinning in general. Chat pinned to Reduced, pictures pinned to Boost,
coding pinned to Max, any combination, with a plain view of what is pinned and a way to change it.

- **Levels are the resource-tier ladder:** Reduced, Standard, Boost, Max ([resource-tiers-2026-10-27.md](resource-tiers-2026-10-27.md)). Each feature
  offers only the levels something really applies, and a feature cannot be pinned to a level it lacks (Jesse, 2026-12-02). Today: chat and coding offer Standard and Max; pictures, image tools and music offer Standard only. Standard is the default and means no change. A level is added to `FEATURE_LEVELS` in the Stack in the same change that makes it do something.
- **A pin holds a level until it is released.** Nothing ends it by itself (the old 4-hour cap is gone). A feature without a pin is **automatic**: Standard, or Max until its idle timer ends it.
- **The record gains** `level`, `levels`, `pin` (`level`, `set_by`, `since`, or null), `enforced` and `enforced_note`. `pinned` stays and means a pin exists. `mode` and `modes` stay for older callers (additive).
- **`PUT /stack/v1/modes/:feature` takes `level`** (or the older `mode`) and `pinned`. Reduced and Boost are always pins. Max is automatic unless pinned. Standard clears a pin unless `pinned` asks to hold it.
- **Next levels, one slice each (MODES-NEXT):** chat Reduced, picture Boost, music Boost and Max, image Boost. Pictures and video already have a household default quality (Standard or Boost, `allowedQuality`); the picture Boost pin must be that one setting, not a second copy, so its owner (Stack record or Home setting) is decided when that slice starts.
- **Where it shows:** Settings, Stack, Models, Modes and the Stack admin page (Modes screen). Both list one row per feature with level, Pinned or Automatic, a level menu and Release. Open: a Pinned badge on each tool (chat model chip, picture, video and song cards).

## Pins are hard holds, checked by the tiering system (Jesse, 2026-12-02)

Two systems, two jobs. **Queuing** keeps requests fair. **Tiering** shares the machine out, dynamically. A pin never touches the queue; it is an input to tiering.

- **A pin keeps a feature at its level until it is undone.** Any level the feature has, Reduced included (this reverses the 2026-10-27 note, where Reduced was only ever applied by the system). Pinning every feature to Reduced to leave the Studio free for something else is allowed.
- **Tiering is never overridden by a pin, and never overrides one.** It recalculates every unpinned feature around the pins. A request cannot go above or below its feature's pin (Home: `authorizeTier`, `allowedQuality`); age and permission gates run first and still outrank a pin.
- **A pin is checked before it is saved** (Stack, `featurePinPlan.ts` fed by `featurePinCheck.ts` from the governor's caps, the tier candidates' peaks and the Max swap's memory plan). It is refused with a sentence, never saved and silently lowered later:
  - a level this computer can never hold, or has no model for;
  - a level that cannot run beside a pin that holds the machine (chat or coding in Max), and a Max pin that would leave another pinned level without room;
  - two holders of the machine (chat and coding share one swap).
  Standard and Reduced always fit. Two job features both pinned to Max are allowed: the queue runs their jobs one after another.
- **Chat Reduced is built:** the pin is one more holder of the Stack's Reduced state (`pin`, beside `home`, `max-window`, `watchdog`), kept until released and never dropped by the lease timer. Home's Max chat lease refuses while chat is pinned at another level ("An admin pinned this at a lower level").
- **Pins survive a restart:** saved in the Stack's data directory (`feature-pins.json`) and put back at boot; a pin that cannot be re-applied (chat still starting) stays on its record as failed with the reason and is retried each tick.
- **Still unbuilt, by design:** Reduced for the features that have no Reduced model applier (pictures, video, music, image tools), and Boost for music. A feature offers only levels something applies.

## The record

One row per feature at the Stack, in the shared spec shape (id, provenance, clock stamp; principle 3):

| Field | Meaning |
|---|---|
| `feature` | `chat`, `coding`, `picture`, `image`, `music` (decided 2026-12-01; more are added by adding a row) |
| `modes` | The modes this feature offers, for example `normal`, `max` |
| `mode` | Where it is now |
| `target` | Where it is going (differs from `mode` while switching) |
| `state` | `stable`, `switching`, `failed` |
| `held_by` | Who asked: a Home person id, `operator`, or `none` |
| `since` | When the current mode began |
| `grace_ms` | This feature's idle time before it returns to normal |
| `releases_at` | When the timer ends it, or null while a request is in flight or it is pinned |
| `pinned` | An admin kept it up; still ends after the pin cap of quiet |
| `reason` | Plain sentence when `state` is `failed` |

Rules carried over: a request in flight keeps the mode; a failed switch leaves the feature in `normal` and the Stack
puts the residents back; a watchdog eviction drops it.

## Stack side (`getmaipai/stack`)

- `GET /stack/v1/modes` lists every record. `GET /stack/v1/modes/:feature` returns one.
- `PUT /stack/v1/modes/:feature` sets `mode` (and optional `pinned`, `grace_ms`). `DELETE` releases it.
- The Stack runs the idle timer. It no longer needs Home to call `tick()` for it to end.
- `/stack/v1/coding/mode` stays as an alias for the `coding` row for one release (API changes are additive).
- Two credentials: Home's token (Home's calls) and an operator key kept in the Keychain (CLI and operator page). Both are logged by caller.
- CLI: `stack modes` lists, `stack modes set <feature> <mode>`, `stack modes release <feature>`.
- Operator page: one table of the records with Release and Set buttons, shown on the Stack's own port.

## Home side

- **Settings, Stack, Modes** (admin only): the Stack's rows as a table, each with mode, who holds it, time until release, and its idle time. Buttons: Set Max, Set Normal, Release, Pin. A switching row shows progress; a failed row shows its `reason` and a retry.
- **Chat's Max pick** stays. It becomes a request to the Stack's `chat` record. The chat picker and Settings read one source and cannot disagree. Everyone who is allowed Max can start it; only an admin can release it early.
- **Built 2026-12-02: the lease keeps the decisions, the Stack keeps the record.** Who may take Max, waiting jobs, requests in flight and handing over depend on
  Home's people and job queue, which the Stack cannot see, so `chatLease.ts` keeps them. After a take it tells the Stack's `chat` record who holds Max, and each
  chat turn touches the record (`POST /stack/v1/modes/chat/touch`) so the Stack's idle timer waits for an answer to finish. Both calls are best effort: an older
  Stack without the record changes nothing. The Stack's timer is the backstop: a Home restart or crash can no longer strand Max, because the Stack ends it by its own
  clock, and the Stack's records follow the engine's real mode, so a Max started any other way still shows up (held by `unknown`).
- **Release rule, open:** the chat picker's "give it back" (`DELETE /api/ai/chat-lease`) stays holder or admin so a non-admin adult can undo their own pick. The
  Modes page and its routes are admin-only. Jesse decides whether the picker's release becomes admin-only too.
- Routes: `GET /api/ai/stack/modes`, `PUT` and `DELETE /api/ai/stack/modes/:feature`, mirroring the Stack's paths (`aiStack.ts` pattern). Admin only; the refusal line says what went wrong and who to ask.
- Copy for each feature's Max, in plain words ("Chat uses the big model while this is on; picture jobs wait.").

## Rules this must keep

- Age and surface gates still outrank Max: a teen, child or guest never holds it (RULES.md rules 0 and 8). The Stack record carries `held_by`; Home does the gating before asking.
- Nothing about a person's text goes in the record (rule 6a): ids, times, states only.
- No household details in Stack code; settings-driven, for all users.

## Build order

1. **MODES-STACK-01** (stack): the records, the idle timer, `GET` and `PUT` and `DELETE`, the alias for the coding route, tests.
2. **MODES-STACK-02** (stack): the operator credential, the CLI, the operator page.
3. **MODES-HOME-01** (home): the Stack client methods and the admin routes, with tests.
4. **MODES-HOME-02** (home): `chatLease.ts` becomes a client of the chat record; admin-only release; startup reconcile removed.
5. **MODES-HOME-03** (home): Settings, Stack, Modes page, catalogs, a preview at desktop and phone width.
6. **MODES-NEXT-01 to -03**: give `picture`, `image` and `music` a real Max switch, one slice each. Until a feature has one, its record lists `max` as unavailable with the reason "No Max switch is built for this feature yet." The Stack today has one real switch (coding mode, which chat Max also uses), so slice 1 backs `chat` and `coding` with it.

Each slice is one to six files and a test that can fail, which fits the local coder (Max).

## Open

- Whether `picture` (generated pictures) and `image` (the Image editor: remove background, erase, upscale) are two features or one. Written as two, following Jesse's list.
- Whether the operator key is one key in the Keychain (proposed) or tied to a Home admin sign-in.
