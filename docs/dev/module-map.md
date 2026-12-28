# Module map

Hand-written; names, not line numbers. Read this first, then open the file. For one screen or package page use the generated
[code-map.md](code-map.md). Recipes ("where do I change X"): [recipes.md](recipes.md). Scripts: [process.md](process.md).
Rules that override everything: [../design/RULES.md](../design/RULES.md).

## Repo shape
- `backend/` Bun, Hono, Zod, Drizzle on SQLite. `frontend/` React and Vite. `scripts/` the delivery tools. `docs/` design records, dev notes, user docs.
- Shared shapes and the settings registry come from `getmaipai/commons` (`@maipai/spec`, `@maipai/core`, `@maipai/ui`), pinned by tag in `package.json`. Never copy them here.
- Tests sit beside the code (`*.test.ts`) and in `backend/tests/` and `frontend/src/tests/`. Fixtures: `backend/tests/fixtures/`, helpers `backend/tests/support/`.

## Backend (`backend/src`)
| Area | Where |
|---|---|
| App wiring, every route mounted | `app.ts` (`app.route("/api/...", x)`), start in `index.ts`, wire types `wire.ts` |
| HTTP routes, one file per area | `routes/` (`turn.ts` chat turn, `conversations.ts`, `settings.ts`, `setup.ts`, `apps.ts`, `backups.ts`, `devices.ts`, `companions.ts`) |
| Chat turn engine | `lib/turnMachine/` (`machine.ts`, `turnNext.ts`, `nodes/`, `toolGates.ts`, `research*.ts`, `speaker.ts`); turn helpers `lib/turn*.ts` |
| Age, audience and surface gates | `lib/gate/decide.ts`, `lib/ageBand.ts`, `lib/audience.ts`, `lib/adultLock*.ts`, `lib/contentPolicy/` |
| Content filter, ratings | `lib/filter/` (`door.ts`, `pass.ts`, `textGate.ts`) |
| Memory | `lib/memory*.ts`, `lib/retrieval/` |
| Search | `lib/search/`, `lib/searchAssist/`, `lib/searchEngines.ts`, `lib/webSearchBudget.ts` |
| Engine and Stack link (Home's only caller of Stack) | `lib/stack/` (`client.ts`, `link.ts`), `lib/engine*.ts`, `lib/stack*.ts`, `lib/chatLease*.ts` |
| Tier leases (Boost, Max) | `lib/tierLease/policy.ts`, `routes/aiTiers.ts`, `routes/codeGateway.ts` |
| Coding mode | `routes/codingSessions.ts`, `lib/codingTurns.ts`, `lib/stackCoding*.ts` |
| Media: pictures, video, music, films | `lib/pictures/`, `lib/videos/`, `lib/films/`, `lib/music/`, `lib/media/`, `lib/imaging/` |
| Video clips from films | `lib/films/clipTier.ts` (film level and engine ceiling), `spanLines.ts` (long dialogue across shots), `typeGuides.ts` (talking head and doorbell camera prompts), `mouthCheck.ts` (local mouth and face check), `run.ts` and `engines.ts` (take checks and best result); `lib/videos/frameToPicture.ts` (chat frame-to-picture tool) |
| Film production state | `lib/films/productionReducer.ts` (production event reducer), `lib/films/store.ts` |
| Turn completion callbacks | `lib/turnCompletion.ts` (completion listeners used by conversation history and video jobs) |
| Music songs: lyric writer, restyle, quality gate | `lib/music/lyricsWriter.ts` (writer), `lyricProfile.ts` and `lyricReferences.ts` (style checks, `music.lyric_references_online`), `restyleLyrics.ts` and `restyleLayout.ts` (restyle words and phrasing), `lyricMatch.ts` (words-heard score, one retake), `sungCheck.ts` (the as-sung check: the Stack's transcript through the filter door, withholds a hit), `minorSong.ts` (teen and child song lanes, closed: the child rewrite, the job chokepoint), `jobs.ts` (stages, unchecked fallback for adults only). The Stack picks the engine and sets loudness. |
| Settings keys (declared here, registry generated from spec) | `settings/*Keys.ts`; `bun run gen:settings` in `backend/` |
| Database | `db/schema.ts`, `db/migrations/NNNN_*.sql`, `db/migrate.ts` (`bun run db:generate` makes a migration) |
| Package host (every feature is a package) | `lib/apps.ts`, `lib/package*.ts`; packages in `backend/packages/<id>/` (`manifest.json`, `handler.ts`, `pages/*.json`) |
| Auth and credentials | `routes/auth.ts`, `routes/authSessions.ts`, `lib/session.ts`, `lib/apiKeys.ts`, `middleware/auth.ts` |
| Background jobs, scheduler | `lib/jobs/`, `lib/schedules/`, `lib/backgroundWork.ts` |
| Routines (HOME-06) | A routine described in words or shown in a photo of a letter has two doors: the Reminders screen (`routes/routines.ts` drafts, nothing saved; `lib/schedules/routineDraft.ts`, `routinePhoto.ts`) and chat (`routine_create` in `lib/assistant/tool.ts`, steps checked all or nothing by `lib/schedules/routineSteps.ts`, a card names every step, then each becomes an ordinary turn schedule). Adults only; a teen or child gets neither. A letter with a date becomes a one-date schedule, which is the calendar entry (there is no separate calendar write). Test: `backend/tests/home-06-routine-by-words.test.ts`. A task may name one saved skill (`scheduled_tasks.skill_id`); `lib/schedules/routineSkill.ts` adds its instructions to that run if the person may still use it. Test: `backend/tests/routineSkill.test.ts`. |
| Errands | `lib/errands/errand.ts`: people-started research goals use a model-written, bounded read-only plan and one step per background tick; phone calls and a request to choose one booking or purchase option retain the fixed compare-and-ask flow. Each tick stores progress and the written answer on the errand. `lib/planSteps.ts` limits generated plans to the configured step ceiling. |
| Money (MONEY-01) | `lib/household/money.ts` (the `money` tool: budgets, expenses, confirm card; off until `tools.money.enabled`, adults only, never temporary; offered only when a place is left under the cap; bench row `money-tool`), `lib/money/store.ts`; budgets are added and edited on `/money` (`routes/money.ts`, `apps/money/`, same checks, no chat tool), spec records `money-budget`, `money-expense`. Package `money`. |
| Calendar screen (CAL-SCREEN-01) | `routes/calendar.ts` (`GET /api/calendar/events`, read only, same role rules as the chat tool), `frontend/src/apps/calendar/`. |
| Helper thread | `lib/helperThread.ts`: each adult has at most one helper thread, an ordinary chat (`conversations.helper`, one per person by a partial unique index) tied to their default companion. Briefs, task questions and finished task reports are posted into it as assistant messages (no episode, no judge pass); their notices link to `/chat?conversation=...&turn=...`. A reply typed there answers the waiting task question through `answerTaskQuestion` or `answerErrand`. A child or teen gets none. |
| Backups, updates, install | `routes/backups.ts`, `lib/backup*.ts`, `lib/stackUpdates.ts`, `setup/` |

## Frontend (`frontend/src`)
- `main.tsx`, `App.tsx` boot and routes; `shell/` the app frame (rail, dock, alarms, mini player, ambient companion).
- `apps/<name>/` one folder per app: `chat`, `settings`, `home`, `library`, `memory`, `people`, `reminders`, `clock`, `code`, `notifications`, `privacy`, `setup`.
- Chat long work plans use the backend's `research_plan` timeline calls in `apps/chat/chatToolUis.tsx`; the shipped `ToolTimeline` plan prop renders titled steps and progress above ordinary tool calls. Short turns with fewer than two plan steps keep the existing compact timeline.
- Settings, Stack (STACK-MENU-SYNC-01): the spec section `stack` in `areas.json` is drawn by `shell/pages/settings/SettingsAreaPage.tsx`; its views are registered in `shell/pages/settings/settingsViews.tsx` (`stack.general`, `home.engine_admin` for Models, `stack.monitor`, `stack.maintain`) and live in `apps/settings/stack/` (`StackGeneral`, `StackDown` (the shared Stack-down card and `withStackDown`), `StackTabs`, `StackScreenStubs`, `stackScreens.ts` which reads `spec/stack/screens.json`). Models and Styles keep `AiModelsPage` and `StylesTab`. `StackAdminLink.tsx` is the one Open Stack admin button. Old `/settings/ai` and `/settings/media?tab=styles` addresses redirect through `movedSettingsTarget` in `settingsRedirects.ts`. Backend: `routes/aiStack.ts` `GET /api/ai/stack/general` over `lib/stackGeneral.ts`.
- `lib/` API clients and helpers (`api.ts`, `assistantTurnStream.ts`); `kit/` Home's kit hooks (shared Elements come from `@maipai/ui`, never forked).
- `i18n.ts` and `locales/` (en-US source, en-GB, es); `dev/` lint tests for UI rules (`bun run lint:ui-rules`).

## Scripts and delivery (`scripts/`)
Land `land.sh` (queue), `lander.sh` and `watcher.sh` (daemons), `pipeline.sh` (status, wait), worktrees `wt.sh`, gate `check.sh` with `gate/`,
preview `dev.sh`, live hub `ship.sh` (only on Jesse's word), pins `pin.sh`. Full sheet: [process.md](process.md). Each script's purpose: [../../scripts/INDEX.md](../../scripts/INDEX.md).

## Invariants (one line each, full text in RULES.md)
- Age and surface gates outrank everything; the model decides when to search; no length cap on adult written chat.
- A failed tool never fails the answer; shipped parts only; port before delete.
- Kit Elements ship as they are: no `className` that changes shape, spacing or color on them.
- Shared record shapes change in `commons/spec` first, then here. API changes are additive. No outbound connection without the org `docs/PRIVACY.md`.
- Never preview on the live hub (3000) or the main checkout's 8787; a change reaches the hub only through `ship.sh` on Jesse's word.
