---
title: "YouTube in Home plays ad-free through the Stack, behind one household limiter"
type: decision
audience: developer
status: proposed
date: 2027-01-01
---

Home gets YouTube search, ad-free playback, saved copies and a linked account by rebuilding the Loki Doki capability. Every request goes from the Stack through one household limiter. Jesse directed this on 2027-01-01 and asked for full parity.

# YouTube in Home plays ad-free through the Stack, behind one household limiter

## Context

The [live video design of 2026-10-17](live-video-2026-10-17.md) kept the official player, with ads and no Apple TV path. On 2027-01-01 Jesse asked for the Loki Doki capability inside Home and ruled five times in the question wizard. RULES V2 holds the rulings; the [reference tables](youtube-in-home-tables-2027-01-01.md) list them.

## Decision

1. **Access.** The Stack reads a video with a maintained InnerTube library. When that fails for a reason other than a block, it tries `yt-dlp` once; `yt-dlp` is also the downloader. The client is one setting, never rotated at run time.
2. **One choke point.** Every request passes the limiter (SERVICE-WALL-01), its numbers in the one `service-wall` spec record. On a block nothing is sent through that exit for 24 hours, not even a probe. A block is a 429, a captcha, a bot check, a sign-in wall, a 403 on a fresh address, or three failures in a row. Only a 403 on an expired address gets one fresh address. Nothing else sends a request.
3. **Playback.** Devices ask Home, which relays from the Stack (its only caller). The Stack reads in bounded ranges that resume.
4. **Apple TV.** H.264 up to 1080p is HLS built from the file's own index, with no transcode. 1440p and 2160p use a hardware HEVC transcode.
5. **Account.** A person links a YouTube account by TV device code. It syncs subscriptions, Watch Later and Liked, never plays, and its token is encrypted in the credentials center.
6. **Tokens.** A supervised side process in the Stack mints bot check tokens, through the same limiter and exit.
7. **Gates.** The C5 choke points apply: feature access, the request, the result and every list, so no row over the viewer's ceiling leaves the server. The same check runs where a video id becomes playable: stream, HLS, file, save and export. An unrated video is hidden from a child or teen unless an admin allows it (C4). Defaults: a child sees an approved list, a teen gets strict search, a guest gets what the admin chose, an unknown speaker or shared screen gets the child result, an adult is unfiltered. An admin can change these (C3); the child or teen cannot.
8. **Skips.** The three skip services are asked under the same limiter. Each has an off switch per household and per person, off for a child by default.
9. **Tests.** Parsers run on hand-written fixtures. No test touches a service.
10. **Exit.** Every request, in process or from a child program, goes through the Stack's network routes under declared purposes, the home address by default; an admin may set a VPN rule. A route that fails never switches to the home address. The route a lookup resolved to is passed as the call's own route on every later request for that video, so a host rule cannot split them. The linked account stays on one exit.
11. **Blocks per exit.** The daily caps are household-wide across all exits; only the 24-hour stop is per exit. The limiter never changes the exit. An admin may change the rule by hand, and the stopped exit stays stopped.
12. **Followed channels.** A channel is checked from its feed, one at a time, inside the background cap. No request per video; nothing fetched ahead of a person asking.
13. **Parity.** Every Loki Doki video feature is reviewed and rebuilt, never carried (principle 8).

## Consequences

- Relaying streams with background fan-out blocked the home address on 2026-08-28. The relay is back; the limiter and the ban on fan-out are the only protection.
- `yt-dlp` breaks when the service changes; the Stack must update it without a Home release.
- This is outside the service's terms, and the account could be restricted. `THIRD-PARTY-SERVICES.md` needs a note.
- Not proven: the library and token process under Bun, and H.264 above 1080p.

## Supersedes

- [live-video-2026-10-17.md](live-video-2026-10-17.md): sections 1, 3, 5, 8, 10 and 13, the teen filter in section 4, and the quota ledger and probe in section 6; full list in the [tables](youtube-in-home-tables-2027-01-01.md). "No cookies" and "no background fan-out" stand.
- [media-apps-blend-2026-10-17.md](media-apps-blend-2026-10-17.md): the section 4 rows on skip services, the stream relay, Apple TV HLS and the four dropped features; section 8's and MEDIA-STACK-01's quiet for YouTube hosts; section 9; section 15 answer 2.
- [packages-apps-and-integrations-2026-10-17.md](packages-apps-and-integrations-2026-10-17.md): section 4.3's probe and one-hour quiet, for YouTube only.
- Lessons L1 to L24 stand except where one forbids a relay, tokens, a second method or the TV sign-in.
