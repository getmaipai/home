---
title: "YouTube in Home: review changes, options, privacy rows, build order and replaced sections"
type: reference
audience: developer
status: proposed
date: 2027-01-01
---

Lookup tables and lists for the YouTube in Home decision record: what changed from the Loki Doki build, the options weighed, the privacy rows, the build order, and each replaced section. The record holds the decision.

# YouTube in Home: review changes, options, privacy rows, build order and replaced sections

These tables belong to the [YouTube in Home decision record](youtube-in-home-2027-01-01.md).
No request was sent to YouTube to write either page.

## Jesse's five rulings, 2027-01-01

1. **RULES V2.** YouTube requests go only through one household limiter in the Stack: daily caps, no background fan-out, no retry chains, a stop for a day when blocked.
2. **Extraction.** The Stack may make bot check tokens and try one second method when the first fails, never through a block.
3. **Skip services.** Home may ask SponsorBlock, DeArrow and Return YouTube Dislike about a video.
4. **Exit.** YouTube uses the home address unless an admin sets a rule to a VPN route.
5. **Blocks.** A block rests that exit only. Replaced the same day: [the limiter picks the exit by itself](youtube-exits-automatic-2027-01-01.md).

## What the Loki Doki review changed

| Loki Doki did | Home does |
|---|---|
| Gates on the info route only; a child could edit their own limits | The C5 choke points on every route; limits are admin-only |
| One client, no tokens, no limiter | Tokens and one limiter |
| Stream cut off after 30 seconds; a dead address re-served after a 403 | Bounded reads that resume; one fresh address after a 403 |
| A partial account answer deleted synced lists | Sync never deletes on a partial answer |
| Tokens in plain text | Encrypted in the credentials center |
| Audio picked by bitrate | The original language track |
| No tests | Fixtures for every parser |

## Reuse check

Already in Home or the Stack, and used as is: the Stack `media` jobs with pinned `yt-dlp` and ffmpeg, the Stack's network routes, fetched-file storage, the Videos app and its player, the progress record, the credentials center, the role ceilings.

| New part | Options considered | Choice and why |
|---|---|---|
| Reading a video | A hand-written client (what Loki Doki had); `yt-dlp` alone; a maintained InnerTube library | The library, with `yt-dlp` second. The hand-written client had no tests and one client; `yt-dlp` alone is slow to start for every play |
| Tokens | None; the `yt-dlp` provider plugin; an in-process mint | The provider as a side process. No tokens means most clients fail; an in-process mint is unproven under Bun |
| Apple TV stream | The service's own HLS; transcode everything; HLS from the file's index | The index. The service's HLS is not dependable; transcoding 1080p wastes the hub |
| Relay | Direct addresses to the device; an existing proxy server | A relay in the Stack behind Home. Addresses are bound to the exit that asked, and the Stack's only caller is Home |
| Child programs on a route | None today: `yt-dlp` and ffmpeg get no route | The Stack passes the resolved route to each child program. New Stack work |

## Privacy rows

| Data | Goes to | When |
|---|---|---|
| Search words, video and channel ids, the home address | YouTube hosts | A person searches, opens or plays; a followed channel is checked |
| The linked account's token | Google sign-in hosts, and YouTube hosts | Linking and each sync |
| The video id | SponsorBlock, DeArrow, Return YouTube Dislike | A person opens a video, unless switched off |
| Token challenges | Google hosts | The token process refreshes |
| All of the above | The VPN provider of the chosen route, in place of the home address | An admin set a YouTube rule to that route |

## Build order

1. Spec records, the limiter (SERVICE-WALL-01) and child programs on network routes. Nothing is sent before these are on the path.
2. Saved copies and followed channels (MEDIA-ONLINE-01).
3. Search, channel pages and playback to 1080p in the Videos app.
4. The linked account.
5. Apple TV HLS, then the HEVC tiers.
6. The rest of Loki Doki's features: history and watch state, playlists and collections, live recording, automation and channel auto-save, the export to a media server, content filters and time budgets, storyboards, chapters, transcripts, comments, and the summary and ask tools.

Each step gets its own backlog item and architect verdict before work starts.

## Consequence for a VPN exit

A VPN exit is challenged more often than a home address, and streams through it are slower.

## What it replaces, section by section

- [live-video-2026-10-17.md](live-video-2026-10-17.md), sections 1 and 3: the Data API and IFrame player are replaced by Decision 1 to 4. "No yt-dlp, no InnerTube, no stream proxy" no longer holds; "no cookies" and "no background fan-out" stand.
- Section 4 of that note: the teen filter that "no setting reaches" gives way to C3. The age table otherwise stands.
- Section 5: the read-only OAuth family account, and "never the TV client's private sign-in", are replaced by Decision 5.
- Section 6: the quota-unit ledger goes with the Data API, and the six-hour probe is dropped for YouTube; the request caps stand, kept household-wide. Sections 7 and 9 stand, applied to this access method.
- Section 8: "never falls back to another access method" becomes one second method, never through a block.
- Section 10: a stage no longer needs approval in the moment once the limiter is on the path (V2).
- Section 13: D1 is answered (the `yt-dlp` path); D2 is no longer needed.
- [media-apps-blend-2026-10-17.md](media-apps-blend-2026-10-17.md), section 4 rows: "drop DeArrow and dislikes" is reversed; the privacy proxy row "drop" is reversed; Apple TV HLS moves from "later" to step 5.
- Rows "drop boost and zoom", "Plex export", "Family picks" and "Linear channels" of that matrix give way to Decision 13; each gets its own verdict.
- Section 9 of that note: a stream-only item now plays through the hub as well as showing Save.
- Section 15, answer 2: "Saved copies", with unsaved results on the site's embed, is replaced by Decision 3.
- Lessons L1 to L24 stand except where a lesson forbids a relay, tokens, a second method or the TV sign-in, which the rulings above now allow. L10 and L11 (no cookies) stand: this record uses none.
- [packages-apps-and-integrations-2026-10-17.md](packages-apps-and-integrations-2026-10-17.md), section 4.3: for YouTube the six-hour probe and the one-hour quiet after three failures are replaced by the 24-hour stop per exit with no probe. The rest is the limiter this record depends on.
- [media-apps-blend-2026-10-17.md](media-apps-blend-2026-10-17.md), section 8, and MEDIA-STACK-01's 30-minute quiet per host: for YouTube hosts the stop is 24 hours per exit, and "a person's own request still runs" no longer applies during it.
