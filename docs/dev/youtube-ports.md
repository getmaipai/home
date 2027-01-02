# YouTube ports: channel and library housekeeping

This note lists the next channel, library and safety improvements to the Videos app, and the ideas set aside with the reason for each.

Every item keeps the standing rules: no cookies, every upstream request through the one limiter, no new requests to YouTube from these features, the child and permission gates unchanged, and shipped kit parts only.

## Build

| Row | What |
|---|---|
| YTPORT-01 | A test walks every YouTube read a child can reach, including the list scopes, and checks the child is refused |
| YTPORT-02 | Following shows one entry per channel, and its settings (including skip Shorts, shortest and longest length, start date) in one place |
| YTPORT-03 | "Not interested" can be undone, and "Fewer from this channel" hides a channel for 30 days, also with undo |
| YTPORT-04 | A pasted link that carries a start time opens at that time |
| YTPORT-05 | A followed channel can be set to never skip segments, to support it |
| YTPORT-06 | A saved copy keeps its description and picture after the original is gone |
| YTPORT-07 | Removing a saved copy can be undone for a while |

## Not building, and why

| Idea | Why not |
|---|---|
| Music skips, blocking, AI labels, upload notifications, word-by-word lyrics | Another build covers them |
| Live playback, SABR, audio language and fetch behavior (including downloader version checks) | Another build covers them |
| Play next and Add to queue on video cards (YTPORT-08, open) | Videos have no queue yet; it belongs with the playlist queue work in progress |
| Bulk select and bulk actions | Needs a new shelf prop in the shared kit, a large change for little use |
| Speed lock on hold | Needs a shared player change |
| Apple TV work | No Apple TV client exists yet |
| Scrobbling to an outside music service | A new outgoing connection that needs its own privacy row, for low value |
| Volume per output device, skip silence, most-replayed jump, radio mood and decade filters, a separate simple view | Low value or they need a design decision of their own |
| Download list waiting time and retry | Part of the offline page work already in progress |

## Downloads, second pass

- One download mechanism (`backend/src/lib/media/downloads.ts`): download hours, the job under way, the failure sentence, per-source notices and view counts. Videos and podcasts plug in by adapter name; a new source does the same.
- A check saves the newest few plus every upload since the follow began. What does not fit waits for the next check.
- Shorts are left out when the feed links them under `/shorts/`. An older engine does not say, and then the one minute floor applies.
- A saved copy plays from the hub when reached from search or a link, after the same gates. Choosing a quality or an audio language still streams.

## Up next queue and family creators

This replaces the earlier "card queue is open" note and the three action limit on library video cards (now up to eight).

- One Up next list per person and app (`lib/media/upNextQueue.ts`). Video cards offer Play next and Add to queue; the watch page plays the queue before anything else and drops an item once opened. Autoplay off still means nothing is offered. The kit holds up to eight card actions, so the YouTube home shelves offer both.
- Publishing a clip made at home gives it a title and shares it with the household. It then appears on its maker's channel page and can be a Family Pick. Adult-only clips and children are refused by the share rules.

## Settings page and offline list

The personal YouTube settings page also holds: hidden channels and words a person adds themself (they only hide more, and never
change an adult's limits), import and export of followed channels, the limits in force, and a switch that hides video pictures.
A failed save or check shows Home's own sentence; what the service said stays in the log.

Video pictures can also be a still from the video: rows then ask `/api/media/youtube/thumb/{id}?frame=1`, and the Stack's picture
route answers a frame. An engine without that field answers the uploader's picture.

The podcast episode and music player screens have Insights and Timeline tabs. They read the item's own transcript on this hub,
answer only for an item that app opens for the person, and send nothing to the web. The timeline is a list to read: package
pages have no "play from here" action.
