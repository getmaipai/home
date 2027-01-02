---
title: "Playback gaps: live watching, original audio, refusal reasons"
type: decision
audience: developer
status: proposed
date: 2027-01-02
---
Summary: Live streams play through the Stack relay, the uploader's own audio beats an automatic dub, a person can choose an audio language that is remembered per channel, and members-only, paid and premiere videos say why they will not play.

## Context

The Stack refused every live stream and took YouTube's default audio flag, which can point at a dub. Refusals shared one sentence. The rules are unchanged: V2's one limiter, no retries, no cookies, tests use hand-written fixtures.

## Decision

| Gap | Choice |
|---|---|
| Live | The Stack reads the live playlist when a player asks for it and rewrites every address to its own. Each playlist read and each part is one request through the egress door on the session's exit. The first failed request ends the session's requests, so a player's own retries reach nothing. The child ceiling applies to live qualities, and each part counts its listed seconds against the daily watch time. |
| Original audio | The Stack marks the track YouTube labels original. Home prefers a saved language, then the original, then the default. |
| Audio choice | A picker on the watch page, shown when a video has two or more languages. The choice is stored per person and channel. |
| Refusals | `members`, `paid` and `upcoming` (with the start time) join the existing reasons. |
| Double fetch | One play is one library read, plus a backup read when the library has no plain address. The Stack counts both on `/stack/v1/youtube/exits`. The stream client is not changed until the count on the home hub shows how often the backup runs. |
| Related videos | A re-read watch page reuses the list it already asked for. |

Server-driven streaming stays as decided in the Stack's `youtube-sabr-2027-01-02` note: not built.

## Consequences

- A live viewer costs roughly 1,400 requests an hour (a playlist read and a part every 5 seconds). They count under the stream cap, which is not raised; at the cap the stream stops.
- Live playback has never run against the service. A first real play on the hub is the proof.
- Changing the audio language reloads the player. A video not in the library starts over.

## Alternatives we turned down

- Handing the live address to the device: it would leave the limiter.
- Sending every audio track to the player and switching there: the player has no audio menu.

## Supersedes

- In [YouTube in Home](youtube-in-home-2027-01-01.md): live streams were record-only. They can now also be watched.
- The Stack's earlier refusal, "Live video cannot be relayed".
