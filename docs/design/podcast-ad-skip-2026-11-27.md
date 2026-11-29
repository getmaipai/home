# Podcast ad skipping on Home (2026-11-27)

**Status: architect verdict pending (owner ordered the build 2026-11-27).** Stack ownership and the service contract follow the Stack plan at `/Users/jessetorres/Developer/github.com/getmaipai/stack/.claude/worktrees/minuspod-ad-skip-integration-c7a6ad/docs/plans/ad-skip-2026-11-27.md` (Jesse, 2026-11-27).

## Scope and saved copies

Segments belong to one stored audio file, identified by its SHA-256, never to an episode URL: dynamic ad insertion means a new fetch can contain different breaks. Stream-only episodes keep publisher playback and have no reliable skip plan. Home submits `media.segments` only for the household's own `origin: fetched` podcast copy. A manual Save queues processing after the copy is committed; an automatic Save does too, but only during idle time. Followed-show polling alone does not fetch episode audio: newly discovered episodes are processed after the existing automatic keep rule has fetched a copy. A person choosing Listen now with skipping enabled first saves a copy, then processes it; if that path is unavailable, Listen now streams the publisher URL with skipping off. Existing saved copies can be queued when the person enables skipping. A replacement file hash invalidates the old plan and gets a new job. Jobs are deduplicated by SHA.

The Stack fetches/analyzes the bytes Home passes by the permitted URL/path contract; Home does not add a detection network call. Stack down or a failed job leaves normal playback available. No cut render is needed for playback: the player seeks over ranges in Home's copy. Stack's optional render is for a later export feature.

## Policy and settings

Settings are declared in the shared settings declaration and rendered by the settings system; Home does not invent a Podcasts-only settings store. Each segment kind has a household default, an optional person's global preference, and an optional per-show override. Kinds are `ad`, `sponsor`, `bumper`, `selfpromo`, `intro`, `outro`, and `recap`; each setting accepts `skip`, `mark`, `off`, or `inherit` (inherit is available to clear an override). A separate `bumpersWithAds` toggle defaults on: when enabled, a detected bumper adjacent to a skipped ad is skipped with that ad as one break. Bumpers otherwise follow their resolved kind policy.

Resolve in this order: per-show override, person's global preference, household default, built-in default. `inherit` means continue to the next layer. Built-in defaults are ads and sponsors `skip`, bumpers `skip`, self-promo `off`, intro/outro `mark` with a user-invoked button, and recap `mark` pending measured quality. For example, with household ad=`skip`, bumper=`skip`, and person global bumper=`off`, a show X bumper=`skip`, show Y bumper=`inherit`, and show Z unset, the results are:

| Show | Bumper override | Person global | Effective bumper | Adjacent skipped ad when `bumpersWithAds` is on |
|---|---|---|---|---|
| X | `skip` | `off` | `skip` | bumper and ad skip together |
| Y | `inherit` | `off` | `off` | ad skips; bumper does not |
| Z | unset | `off` | `off` | ad skips; bumper does not |

The global layer lives on the Podcasts settings page; household defaults are admin-only there. A show's overflow menu has “Skip settings for this show”; each kind shows its inherited value in grey and can be set to a value or `inherit`. Children use the same resolved playback policy and get no segment-review controls. Settings and segment access remain behind existing Podcasts visibility and age gates.

## Player behavior

Playback uses the saved copy whenever an active skip plan is applied. At a range start the player jumps to its end, preserving elapsed position in the original episode timeline. A “Skipped a break” pill summarizes the skipped break, including a bumper skipped with its adjacent ad, and offers Undo; Undo returns to the beginning of the most recent skipped range and suspends automatic skipping for that play session, restoring both segments together when they formed one break. The pill offers “This was wrong”; choosing it rejects the break's segments through Stack `PUT /stack/v1/segments/{id}` so Stack learns for that show. Marked ranges appear on the scrubber. An intro marked for manual action offers “Skip intro”. A user seek into a marked range follows the same mode policy; seeking backward or resuming never loses the person's chosen position.

The timeline remains the source duration and displayed episode time; audible time is the sum of played spans. Seeking maps a timeline position to the corresponding source position, while an explicit skip advances source position and records the skipped ranges for Undo. Saved-copy playback falls back to plain play if the plan is missing or stale. Stream playback never applies stored-copy timestamps.

## Episode page and review

The episode page lists detected segments with kind, source time, confidence and status. `held` segments are grouped for review and never auto-skipped. Confirm or reject sends the person's correction using Stack `PUT /stack/v1/segments/{id}`; Home does not locally rewrite Stack-owned segment truth. Deleting an analysis uses Stack DELETE and clears the Home link. Children have the same playback skipping but no list, held queue, confirm/reject or correction affordance.

## Privacy and failure states

Home adds no outbound destination. Podcast feed and enclosure fetching remain the existing guarded Home fetches; audio analysis is served by the configured Stack. No transcript, title, person identity or listening position is sent beyond the Stack job's required input. Logs carry counts/timing only.

Podcasts states are explicit: **Not processed** (copy exists, no analysis); **Processing** (Stack job accepted or running); **Nothing found** (analysis completed with no segments); **Stack offline** (analysis unavailable; plain play works). A Stack error never blocks Listen, Save or transcript access. A changed copy is shown as Not processed until its new hash finishes.

## Acceptance and verification

Using the seeded dev hub, save a fixture episode and prove that only its fetched copy gets a `media.segments` job; verify the returned record id and SHA bind to that copy, a matching skip plan is exposed, and the scripted Stack stand-in covers queued, completed, empty, malformed, timeout and offline replies. Replace the file and prove stale ranges are not used. Play a saved episode through ranges and Undo without losing source-time position; prove a bumper adjacent to a skipped ad is included in the same “Skipped a break” pill and Undo restores both, and “This was wrong” rejects both segments through Stack PUT for that show. Play the stream fallback with no skipping. Exercise household/person/show resolution including `inherit`, the `bumpersWithAds` toggle, grey inherited values, defaults, held review calls, and child playback with no review route/UI. Verify idle-only automatic work and that logs contain no titles, transcript text, URLs or person identifiers. Open the seeded dev Podcasts app at desktop and phone widths when UI slices are built.

## Build order

All slices use the pinned `media-segments` spec in commons. Sizes are S or M; file lists are expected touch points.

## One skip layer for all players

Jesse's ruling (2026-11-27): skipping and its visual treatment belong in the shared kit `Player`, including the docked mini player. Podcasts, Videos, and every other media app pass data and callbacks to that layer; none builds a second skip UI. This extends MEDIA-PLAYER-01, MEDIA-VIZ-01, MEDIA-VIDEOS-01, and AUDIO-SESSION-01. The kit Player already supports audio, video, and mini layouts, controlled media elements, scrubber progress, chapters, keyboard controls, and Media Session; its current Home uses are in `frontend/src/shell/MediaPlayerRegistration.tsx`, `GlobalMiniPlayer.tsx`, Music speech, and package `player` schema nodes. Commons' `PlayerLiveShowcase` is the story reference.

The shared Player accepts segment ranges (`start`, `end`, `kind`, `status`), a resolved skip plan, and callbacks for seek, skip, undo, hear-anyway, wrong-segment, and missing-ad marking. It owns the shared interaction and presentation: marked ranges on the scrubber, a “Skipped a break” pill with Undo, “Skip intro”, “Skip recap”, “Skip sponsor”, “Hear it anyway”, “This was wrong”, and “Missed an ad”. Audio, video, and mini layouts use the same tokens, labels, accessibility behavior, and state transitions. The mini layout stays compact: the pill and one Skip button sit on the bar, ranges appear on its thin progress line, and tapping the bar opens the full player. The Videos layout overlays the same pill and buttons on the video and puts ranges on the seek bar like a chapter track. Keyboard actions work there too. Reserve overlay space so controls do not move the video layout when an action appears.

One token map defines kind colours, patterns, and icons for all media. Colour is never the only distinction. The spec's additive `media-segments` kind enum adds `interaction` (like, subscribe, or follow reminders), `preview` (what is coming), and `filler` (dead air or silence). Map SponsorBlock categories as follows:

| SponsorBlock category | MaiPai kind |
|---|---|
| sponsor | sponsor |
| selfpromo | selfpromo |
| interaction | interaction |
| intro | intro |
| outro | outro |
| preview | preview |
| filler | filler |
| recap | recap |

SponsorBlock data is non-commercial and is never bundled with Home or Stack. Detection of media files is through the Stack's own `media.segments` job: it accepts audio or video files, decodes a video's audio track, and may use captions as assist. See Stack `docs/integrations.md`, `media.segments`, and `STACK-SEGMENTS-01`.

One shared declaration defines `media.skip.<kind>` with `skip`, `mark`, `off`, and `inherit`. Resolution is per-source override (show or channel), person global, per-app default, then household default, with `inherit` continuing to the next layer. Videos defaults: sponsor, selfpromo, and interaction skip; intro and outro mark. Podcasts retain this note's defaults for ad, sponsor, bumper, selfpromo, intro, outro, and recap. Video has no separate settings registry or player preference store.

Process saved copies and videos downloaded into the Videos app. Never process live web streams. Platform-inserted ads in a video file require the same clean-copy or content-detection path as podcast breaks. A downloaded video usually has no inserted ads, so ad skipping is conditional on a segment actually being present; do not promise that every video contains removable ads.

Acceptance: audio, video, full, and mini layouts render identical kind ranges, status, buttons, labels, and callbacks; keyboard and screen reader behavior is shared; the mini bar opens the full player without stopping playback; video overlays cause no layout jump; stale plans are ignored; saved copies use source-time ranges and stream/live playback has no plan. Stories and tests cover every layout and status, including undo, manual skip, hear-anyway, correction, and missing-ad marking.

### Revised order

| Id | Size | Files and acceptance |
|---|---|---|
| HOME-SKIP-KIT-01 | M | Commons `ui` Player, stories, tests. Add the shared segment, plan, callback props and all audio/video/mini interactions, scrubber ranges, overlays, keyboard actions, and shared kind tokens. First; tag before Home consumes it. |
| HOME-SKIP-MINI-01 | S | `frontend/src/shell/GlobalMiniPlayer.tsx`, media registration and shell tests. Wire the shared mini layout to the resolved plan and callbacks; compact pill and Skip button, thin ranges, expand to full player. |
| HOME-SKIP-VIDEOS-01 | M | Videos package watch page/player binding, video settings, routes and tests. Feed downloaded/saved video plans into kit Player and declare Videos defaults. Verify overlay stability and seek-bar chapter track. |
| HOME-SKIP-SPEC-01 | S | Commons `spec` media-segments schema, fixtures and generated types. Add `interaction`, `preview`, and `filler` additively. |
| HOME-SKIP-STACK-01 | M | Stack `media.segments` video input and caption assist; link to `STACK-SEGMENTS-01`. Decode audio from video files and optionally use captions; test saved-file input and no live stream processing. |

Repoint HOME-ADSKIP-03 and the visual portions of HOME-ADSKIP-06, -07, -10, and -13 at HOME-SKIP-KIT-01. Podcasts supplies data, policy, and callbacks; it does not rebuild Player UI. MEDIA-VIZ-01's shared dock and MEDIA-VIDEOS-01's player integration use the same layer. AUDIO-SESSION-01 remains the single playback session and coordinator.

| Id | Size | Objective, files, acceptance |
|---|---|---|
| HOME-ADSKIP-01 | S | Stack adapter and saved-copy analysis lifecycle; `backend/src/lib/media/podcastSegments.ts`, `backend/src/lib/stack/client.ts`, `backend/src/lib/stackEngine.ts`, `backend/src/db/schema.ts`, migration, save and poller hooks. Scripted Stack tests prove submit/poll, SHA binding, dedupe, stale invalidation, idle scheduling and graceful offline behavior. |
| HOME-ADSKIP-02 | S | Declared household/person/show settings and resolver; commons settings declarations, `backend/src/lib/media/podcastSegments.ts`, Podcasts settings page and show overflow menu/tests. Declare per-kind `skip`, `mark`, `off`, `inherit` for `ad`, `sponsor`, `bumper`, `selfpromo`, `intro`, `outro`, `recap`, plus `bumpersWithAds`; prove show > person > household > built-in resolution, grey inherited values, example policy, and child playback inheritance with no review UI. |
| HOME-ADSKIP-03 | M | Saved-copy skip plan API and shared audio Player behavior; `backend/src/routes/podcastApp.ts`, `backend/src/lib/media/podcastSegments.ts`, `frontend/src/shell/MediaPlayerRegistration.tsx`, player tests. Prove source-time mapping, Undo, marked scrubber, intro button and stream fallback. |
| HOME-ADSKIP-04 | M | Episode segment list and held review; `backend/src/routes/podcastApp.ts`, Podcasts package episode page, review tests. Confirm/reject calls Stack PUT; child receives no review data or action. |
| HOME-ADSKIP-05 | S | Honest processing/empty/offline states and seeded-hub verification; Podcasts package pages and focused UI tests. Verify desktop and phone, plus no outbound Home request. |

## Features the Podcasts app gains

Use shipped kit primitives only: `Player`, `Badge`, `Pill`, `Toast`, `Progress`, and `Dialog`, plus existing episode, chapter, show, settings, and Stack status components. Do not add a design-system part or wrap a kit Element. Phone layouts stack controls and allow horizontal timeline scrolling; desktop keeps the player and detail list side by side. Every state names what happened and the next action.

### Visual features

1. **Scrubber and mini-timeline.** The existing `Player` scrubber renders ranges for ad, sponsor, bumper, intro, outro, self-promo, and recap, with distinct colour and pattern per kind, a visible text legend, and labels available to screen readers. Colour is never the only cue. Tapping a range previews its start in mark mode or jumps over it in skip mode; range preview has a `Toast` action to return to the prior position. On phone the mini-timeline stays in the player and can be scrolled; desktop shows the full-width timeline. No plan shows the normal scrubber; stale plans hide all ranges and say “Skip plan needs processing” with a retry action; children see playback ranges but no review actions.

2. **Skip confirmation and sound.** A `Pill` over the player says “Skipped a break, 2:53 saved” and offers Undo for the current skip window. It includes the associated bumper when paired with an ad. A Podcasts setting toggles a quiet skip sound, with haptic feedback on supported phones; sound and haptic default off. The pill moves above controls on phone and sits beside the transport controls on desktop. If there is no active skip it is absent; failed playback stays audible and shows a `Toast` with retry guidance.

3. **Intro and recap actions.** “Skip intro” and “Skip recap” buttons appear only while playback is inside that marked range and the resolved policy is `mark`. They use existing `Player` controls and disappear at range end or after activation. Both work in the phone control sheet and desktop transport area. Outside a range they are not rendered; children may use these playback actions.

4. **Episode row badges.** Existing `Badge` on each episode row shows one state: Processing, Ready, N breaks skipped, No ads found, Skipping off, Needs review, or Stack offline. Counts include only active ad/sponsor/break skips, not marked ranges. On phone the badge follows the episode title; desktop aligns it with duration. Empty shows omit episode badges; a failed state includes a plain next step in the row detail; child rows omit Needs review.

5. **Two durations and time display.** Episode page shows original duration and estimated duration with resolved skips. The `Player` elapsed and remaining values use skipped time; one tap on the time display opens a `Dialog` with the corresponding original source position and duration. This works at both widths, with the dialog full-screen on phone. With no plan, both durations match; with a stale plan, only original duration is shown with a processing explanation.

6. **Segment timeline and review.** Episode page uses the existing `Progress` timeline plus a list of kind, source start/end, source, confidence, and status. Each row has Play this range; adults with review permission also get Confirm and Reject. “Add a missing break” enters mark-start then mark-end mode while listening; saving creates a segment with source `person`. The timeline/list stack on phone and sit beside episode details on desktop. No segments shows “No breaks found”; a failed Stack request names the failure and offers retry; children receive playback only, with no list or marking/review controls.

7. **Chapters.** The existing chapter list includes break rows as collapsed rows labelled by kind and source-time span. Expanding reveals the range and available player action. On phone rows use the same disclosure; desktop keeps breaks inline with chapters. No breaks leaves the chapter list unchanged; failed or stale plans do not add rows; children can expand playback rows but see no report or review action.

8. **Show settings and summary.** Show page has “Skip settings for this show” in the existing settings view. Each kind displays its inherited resolved value in grey, an override selector, and Reset to inherit. A summary shows ads skipped, time saved, and last processed. Phone stacks settings and summary; desktop places summary beside settings. A show with no data says “Nothing skipped yet”; a processing failure says Stack offline and offers retry. Children see effective playback state only, not controls or personal stats.

9. **Time saved.** A Podcasts page or existing summary card uses `Progress` and text for this week, this month, per show, and household total. Household totals are aggregate and never name a child; no per-person child totals are stored or shown. Phone uses stacked cards; desktop shows the same periods in a compact grid. No activity says “No listening time saved yet”; unavailable data shows the cause and retry; child accounts see household totals without member breakdown.

10. **Global settings layout.** The Podcasts settings page shows the person's global layer and, for admins, household defaults, using the existing settings components. Include all seven kinds, the bumper toggle, and plain-language explanation: “A bumper is a short sound or spoken tag around an ad break.” Explain that a bumper next to a skipped ad is skipped with it by default. Phone stacks sections; desktop uses the existing settings column layout. Empty values show built-in defaults; save errors identify the value that did not save and offer retry; children see no admin defaults or editing controls.

### Functional features

11. **Processing queue.** Enabling skipping processes eligible saved episodes on follow and each new fetched episode, during idle time only. An adult can backfill the latest N episodes of a followed show and open the existing queue view to see position/state and cancel a job. Phone queue is a stacked list; desktop adds progress in a side column. Empty queue says nothing is waiting; errors identify the episode and retry option; children cannot start backfill or cancel review work.

12. **Cross-device resume mapping.** Store resume position against the original source timeline and map it to the current skipped timeline on every device. A position saved before or after a skip resumes at the same source time elsewhere. If the source hash changed, discard the old map and resume at the last valid source position with “Episode changed; skip plan is processing.”

13. **Hear it anyway and Play original.** During the Undo window or by long-pressing a skipped-break control, “Hear it anyway” plays that range once. “Play original” disables skipping for the whole episode without changing policy. On phone long-press exposes these actions in a `Dialog` or player menu; desktop exposes the same actions in the pill/menu. Missing range offers no action; stale/offline plan falls back to original playback and explains why; children may hear a range or play original.

14. **Correction and learning.** Adults can choose “This was wrong” for a skipped break or “Missed an ad” to mark a range. Both submit the correction to Stack for that show; a person mark has source `person`. Confirm success with a `Toast`; on failure preserve the range and offer retry. Controls use the phone menu and desktop row actions. Children get neither correction action nor review controls.

15. **Saved and downloaded copies.** Ship the skip list with each saved copy; do not create cut copies during ordinary saving. Offline playback uses that list against the saved source bytes. A cut copy may be rendered only on explicit export. If a copy lacks its list, play original and show “Skip plan unavailable offline”; if its source hash differs, suppress the list until reprocessed. Phone and desktop expose identical saved-copy behavior; child access follows the same policy and hides export/review controls.

16. **Go and robot parity.** Apple TV and phone Go clients and the robot receive the same resolved skip plan through Home, including source hash, ranges, kind, and policy version. Home remains the plan authority; clients map resume positions as in item 12. If Home is unreachable, clients play the saved copy without skipping and report the connection state. Go uses its native Player surface; robot announces a skip in its existing playback voice/status. No client invents a plan.

17. **Child behavior.** Children use the same resolved skipping policy, Undo, Hear it anyway, and Play original. They receive no confirm/reject, missing-break marking, correction, processing queue, or per-person time-saved controls. Household aggregates never name them. These restrictions apply on phone, desktop, Go, and robot.

18. **Privacy disclosure.** Existing Podcasts privacy page row states that Stack fetches/analyzes episodes itself from the feed host and lists the host. Show the actual Home request `User-Agent` value and explain it identifies Home's fetcher. This row appears at phone and desktop widths. If a feed host is unknown, say it is unavailable; do not claim no request occurred after a fetch failure.

19. **Admin Stack status.** Existing Stack status page adds the segments queue, learned bumper count per show, and “Clear learned bumpers” for a selected show. Clearing calls the Stack-owned operation and confirms completion or failure in a `Toast`; no new kit part. Phone stacks the status rows; desktop uses the existing status grid. Empty queue/count show zero; offline identifies Stack and offers retry; only admins see the action.

20. **Failure honesty.** Every processing, playback, correction, save, queue, and offline state says what happened and what to do next. Reuse row text, `Badge`, `Toast`, and `Dialog`: for example “Analysis timed out. Play without skipping or retry.” Empty is distinct from failed, and stale plans are never labelled Ready. Phone and desktop use the same wording; child copy gives the safe next action without review controls.

21. **Accessibility.** All controls work by keyboard and screen reader, have names and visible focus, and announce skips, for example “Skipped a 2 minute break.” Timeline ranges expose kind, start/end, and action without relying on colour. Phone and desktop use the same accessible names and action order. Empty and error messages are announced; child restrictions do not remove playback control labels.

22. **First-run explainer.** The first time skipping is turned on, show one existing `Dialog` explaining skip ads, mark only, and off, plus what a bumper is and that it may skip beside an ad. Remember dismissal per person; it does not change policy beyond the selected choice. Phone uses a full-screen dialog; desktop uses the standard dialog. Reopen from Podcasts settings; if loading fails, defaults remain unchanged and the person can close or retry. Children do not get the setup dialog and inherit the resolved policy.

## Build boundary

No frontend work is authorized by this first-slice brief. Backend slices 01 and 02 proceed under the owner's ruling; this note does not mark any item approved or complete.

## Visual references (owner mood board, 2026-11-27)

Jesse shared six podcast app mock-ups as ideas. They are references only: the app keeps the shipped kit primitives and restyles by tokens, never copies a layout. What each one gives the skip feature:

| Idea in the mock-ups | Use for skipping |
|---|---|
| Waveform scrubber with a bright played part (dark blue, yellow and orange mock-ups) | Draw ad, bumper, sponsor, intro and outro ranges as coloured stretches on the waveform; tap a range to preview or jump. |
| Audio and Script tabs, and a live transcript panel with speaker names (dark blue and dark desktop mock-ups) | The Script view shows skipped lines greyed with a small kind tag (Ad, Sponsor, Bumper) and a Skipped chip; a person can tap a line to mark or correct a break. |
| Episode rows with a Play pill, length and download state (white and yellow mock-up) | Add a quiet note on the row: skips 8 min, or Processing, or No ads found. |
| Speed button and 15 and 30 second skip buttons (dark blue and neon mock-ups) | The Skip intro, Skip sponsor and Skipped pill sit beside these controls, not over the artwork. |
| Big coloured show cards with a Now playing pill (first mock-up) | The show card shows a small Skipping on badge when the show has skipping enabled. |
| Docked player bar with transcript and volume icons (first mock-up) | The docked mini player carries the Skipped pill and the Skip button, as the shared skip layer section says. |
| An AI summary card under the player (neon mock-up) | Optional later feature: a summary made from the ad-free transcript by the chat role, never from the ads. |
| Follow button on the player and show lists (several mock-ups) | Following a show is when its new episodes start processing, as the lifecycle section says. |

## Stack watches (owner-approved 2026-11-28, AD-SKIP-WATCH-01)

The Stack downloads, schedules, transcribes and detects; Home owns who follows what and who skips what. A show with ad skipping On is registered with the Stack by feed address alone (`POST /stack/v1/watches`); Off registers nothing and analyses nothing, and unfollowing, pausing or switching to Off deletes the watch. A Stack that cannot be reached is told later (`podcast_watches` keeps the wish, retried with a growing pause) and the wording stays calm: it starts by itself when the Stack is back.

- **Settings.** `podcasts.skip.mode` (household: `auto`, `on`, `off`; default `auto`), `podcasts.skip.mode.shows` (a JSON map of per-show `on` or `off`), `podcasts.watch.interval_min` (30, 60, 360 or 1440). `auto` means a new follow starts On only when an adult who chose to skip ads follows it (their own or the household's explicit `skip` for ads; the built-in default is not a choice). That follow writes the show's own On, so the choice stays.
- **Sync.** `lib/media/podcastWatch.ts` reads `watchStatus` and the `watch.episode` and `watch.checked` events. A ready episode is adopted: the Stack's stored copy (`GET /stack/v1/segments/{sha256}/source`) becomes a fetched attachment with that file hash, and its segment record is stored under the same hash, so the skip plan by hash applies. A copy a person saved on purpose is never replaced. Until an episode is ready, and whenever skipping is Off, it streams live with no skipping; the open player never switches plans mid-listen.
- **Progress.** Waiting, Downloading N%, Listening for ads N%, Finding ads, Ready, Couldn't finish with Try again: on the episode row's meta line and menu, the episode page, a "Getting ready for ad skipping" list on Downloads, and the mini player. A progress ring on the Play pill needs a new `episode_list` field in `commons/ui`; until then the row shows the words.
- **An older episode a person asked for.** The Stack lists a feed's newest 50 episodes plus the ones it was asked to work on, so an older episode is missing from its list until the ask is accepted. In `podcast_watch_episodes`, `skipped` on a requested row means the Stack has not taken it yet and `queued` means the Stack said it is in its queue. Each read asks the Stack to start every open ask its list does not show as taken (at most once a minute per episode): 200 starts it, 409 means the Stack already has it, 404 means the Stack has not read it from the feed yet. A `ready` or `failed` event is stored from the event itself, so the end arrives even when the list does not carry the episode.
- **Waiting says why.** A wait is quiet for 3 minutes. After that, or at once when the cause is known (the Stack is not answering, the Stack's own reason for a queued episode), the status carries a `reason`: another episode is running, the Stack has not found the episode in the feed, or how long it has waited. It shows in the row's help text, the episode page and the ad details sheet. `updated_at` on the row is the time of the last change, not of the last read.
