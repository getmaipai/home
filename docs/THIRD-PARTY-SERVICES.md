# Home third-party request budgets

The org's [third-party service rules](https://github.com/getmaipai/.github/blob/main/docs/THIRD-PARTY-SERVICES.md) apply to every connection. This file records Home's named exception and its budget.

## WEATHER-PORT-05: US active weather alerts

`weather.alerts` is a household switch, off by default. When on, Home checks `api.weather.gov` only when someone opens or asks for weather at a US place. It sends the coordinates already rounded for that person's band (about 1 km for adults and teens, about 10 km for a child), with an app-identifying User-Agent and no name or other household information. Non-US coordinates never make a request. The response is cached for five minutes; the first 403 or 429 pauses requests for one hour. A failed alert lookup never fails the forecast.

| Backlog row | Request | Lifetime limit | Pace | Site limit | Stop rule |
|---|---|---|---|---|---|
| WEATHER-PORT-05 | Active alerts at one US coordinate | One cached response per coordinate per five minutes | One every five minutes across the household | None beyond the pace | The first 403 or 429 pauses requests for one hour |

The privacy table lists this connection only while the switch is on.

## Owner's written exception of 2026-09-24: NEWS-07

The [News design, section 8](design/news-app-2026-10-17.md) records the owner's exception for background full text. `news.full_text_prefetch` is a household switch, off by default. It permits the existing reader to fetch items on a person's explicitly followed channels or in their Today top set. It permits no background pictures, related-page expansion, redirect follow-ups or Archive requests.

| Backlog row | Request | Lifetime limit | Pace | Site limit | Stop rule |
|---|---|---|---|---|---|
| NEWS-07 | A story page, through the shared reader and fetch cache | One background attempt per canonical item URL ever, including failure | At most one every 30 seconds across the household | 150 per site in any rolling 24 hours | Respect robots; the first refusal, error or unusable page pauses this class of traffic |

The scheduler offers one idle attempt each minute, below the allowed pace. It uses the shelf poller's idle window and the shared limiter. Receipts and quiet state live beside shelf content in `knowledge.db`, survive item pruning and process restarts, and contain no person id. Clearing that database also clears these receipts. Cache hits spend a reservation, so the limits are conservative. Robots requests accompany a page attempt and do not count as article pages. A redirected robots file or page is left for a person's explicit open.

Quiet mode starts at one hour and doubles after each failed scheduled probe, up to 24 hours, matching the shelf poller's backoff shape. A probe is a different, never-attempted eligible item; the blocked item is never retried in the background. Only a successful article clears the failure count. Foreground reading stays available through its existing guards. A child's sources and sentence gates are checked again at release. No follow list, reading history, name, cookie or question is sent to a publisher.

The privacy table lists this traffic as `platform:news-full-text-prefetch` only while the setting and shelf are on. The setting help states the lifetime, pace and site limits.

## MEDIA-DETAIL-03: song lyrics lookup

The owner's exception of 2026-10-25 permits the Music app to look a single song up on lrclib.net. `music.lyrics_online` is a household switch, on by default. It permits no lookups for a child or for a song made at home, and only when a person opens Lyrics on a song that has no words yet.

| Backlog row | Request | Lifetime limit | Pace | Site limit | Stop rule |
|---|---|---|---|---|---|
| MEDIA-DETAIL-03 | A song lookup on lrclib.net | One per song ever, hit or miss | One a second across the household | None beyond the pace | A refusal pauses lookups one hour, doubling to 24 hours; an answer clears it |

The privacy table lists this traffic as `platform:music-lyrics-lookup` only while the setting is on.

## MEDIA-DETAIL-04: lyric style references for the song writer

The owner's exception of 2026-12-04 permits Home to look up the lyrics of a few well-known songs of a requested genre on lrclib.net, to measure a style profile for the song writer. Songs are found on MusicBrainz in two ways: from a fixed list of three well-known artists per genre kept in the repo (the artist name is sent to MusicBrainz as the search key and the song title and artist to lrclib.net), or, for a genre with no list, from a genre tag. The lyric text is held in memory for one writing run and then discarded; only measured numbers persist, keyed by an anonymous index. `music.lyric_references_online` is a household switch, off by default. It permits no lookups for a child, none for a song made at home, and none when `music.lyrics_online` is off. Library songs that already have words need no lookup.

| Backlog row | Request | Lifetime limit | Pace | Site limit | Stop rule |
|---|---|---|---|---|---|
| MEDIA-DETAIL-04 | An artist or tag search on MusicBrainz and a song lookup on lrclib.net | One lookup per song ever; a genre profile is reused for 30 days | One a second across the household | At most 3 artist searches and 12 songs per writing run | A refusal pauses lookups one hour, doubling to 24 hours; an answer clears it |

The privacy table lists this traffic as `platform:music-lyric-references` only while the setting is on. Design: `docs/design/lyric-references-2026-12-04.md`.

## MUSIC-ID-05: naming a song (Shazam and AcoustID)

The owner chose on 2026-11-14 (question box, option "Add a snippet service", after being told it is an unofficial service, a new outside connection that sends only a small audio signature and may stop working) to add Shazam as a snippet lookup beside AcoustID. `music.identify.shazam` is a household switch, on by default; `music.identify.online` (On, Ask each time, Off) still decides whether any online lookup happens. Both lookups run only when someone asks (a person or the model asks the robot to listen, or a robot's own music listening names a song), never for a child's content, and never for a song made at home.

| Backlog row | Request | Lifetime limit | Pace | Site limit | Stop rule |
|---|---|---|---|---|---|
| MUSIC-ID-05 (Shazam) | One POST of the signature and the clip length to amp.shazam.com, plain `MaiPai-Home` user agent, neutral location, no household, person or device identity | None; an answer is cached by signature | One at a time, one a second across the household, 6 s timeout, no retry | None beyond the pace | A 429 pauses Shazam lookups for 10 minutes; Shazam being unavailable never fails an answer (AcoustID and the library remain) |
| MUSIC-ID-01 (AcoustID) | One lookup of the Chromaprint fingerprint and the clip length on api.acoustid.org with the household's own key | None; an answer is cached by fingerprint | One at a time, at most 3 a second (the service's published limit) | The service's own | A refusal pauses lookups; no key means no AcoustID lookup |

The privacy table lists each destination (`platform:music-identify-shazam`, `platform:music-identify`) only while the settings allow it. Titles and artists never appear on a status or admin page (RULES.md 6a).

## PODCAST-PORT-01: finding new podcasts

The owner's request of 2026-10-27 permits Podcasts to search Apple's public podcast directory (iTunes Search, Apple's top list and its id lookup). `podcasts.directory.enabled` is a household switch, on by default since the owner's decision of 2026-10-28 (spec 0.1.267); `podcasts.directory.teens` (off by default) adds teens. A child never reaches it, and a minor's search words pass the household-name check first. Only a person's own search or opening the top list makes a request; nothing runs in the background.

| Backlog row | Request | Lifetime limit | Pace | Site limit | Stop rule |
|---|---|---|---|---|---|
| PODCAST-PORT-01 | A search, the top list (plus one id lookup) | None | A burst of five, then one every three seconds across the household | Search words capped at 80 characters, 25 results | A 403, 429 or server error pauses the directory for one hour |

The privacy table lists this traffic as `platform:podcast-directory` only while the switch is on.

## RADIO-02: finding radio stations

The owner's request of 2026-10-27 permits Music to read the public Radio Browser directory (three mirrors) for a Radio tab. `radio.directory.enabled` is a household switch, on by default since the owner's decision of 2026-10-28 (spec 0.1.267); a household that turned it off keeps it off. Adults and teens may browse; a child never reaches it and plays only stations a parent saved. Only a person's own browse or search makes a request; nothing runs in the background and no listen report is sent.

| Backlog row | Request | Lifetime limit | Pace | Site limit | Stop rule |
|---|---|---|---|---|---|
| RADIO-02 | Popular stations, or a search by name, country code or genre | None | A burst of five, then one every three seconds across the household | Search words capped at 80 characters, 30 results | A mirror that refuses is skipped; all three refusing pauses the directory for one hour |

The privacy table lists this traffic as `platform:radio-directory` only while the switch is on. Each station's own stream host is a separate outbound call made at play time (RADIO-03).

## RADIO-03: playing a saved station

Pressing Play on a saved station makes the hub open that station's own address and pass the audio to the person's browser from the hub's own address (the page may load media from itself only). It needs no household switch: the person's saved list decides what plays, and a child plays only what a parent saved. Only a person's own Play makes the request; the hub never connects in the background and sends no listen report.

| Backlog row | Request | Lifetime limit | Pace | Site limit | Stop rule |
|---|---|---|---|---|---|
| RADIO-03 | One GET of the station's stream address, asking for in-band song titles (`Icy-MetaData: 1`); no cookies, no referrer | None | A burst of six per station host, then one every five seconds (a Pause then Play connects again) | One station per person (a new Play replaces it), four at once in the home; at most four redirects, each one re-checked against the address guard; audio content types only; HLS is refused until RADIO-06 | The hub closes the station's connection when the listener leaves, pauses or switches; no answer in 10 seconds is an error the person sees |

The song title the station sends stays in the hub's memory while the stream is open and is never stored or logged. This traffic is the same destination the person saved the station for; it is not listed as a platform connection because the person chose the address.

## TALENT-14: public figure synth research

When an adult creates or refreshes a real-person synth, Home asks its enabled adult web search sources for public material about the name in `based_on.name`. A first run can issue three queries; later runs issue one. The scheduled refresh is at most once per day per synth, and a household can make at most 20 research runs per local day. Every query goes through the existing search source limiter, page budget and backoff. The query contains only the public figure's name and, on a first run, the words `interview` or `speech transcript`. It carries no household identity, member name or conversation text. Search providers pass the query to the public engines they use under their existing service rules.

| Backlog row | Request | Lifetime limit | Pace | Site limit | Stop rule |
|---|---|---|---|---|---|
| TALENT-14 | Public figure name; first run adds interview and speech transcript searches | At most one run per synth per day; 20 runs per household per local day | Existing shared web search limiter | At most 3 result pages per query and 9 per first run, subject to the shared host budget | The shared search path pauses on refusal or rate limit; no retry through a block |

### Personal mail and calendar watches

An adult can ask in chat to be told when their own already-linked mail or calendar has a matching row. Home asks for confirmation before saving the watch. While active, the existing scheduler checks during daytime no more often than every three hours, using the same account session and read-only functions as chat. It makes no provider request beyond the existing account sync/read path. A watch sees only its owner's rows. A match is notified only to that person, once per distinct finding, with a cap of three notices per day across their personal watches. An account authentication error stops the watch and sends that person one notice to relink; other read errors defer the next check.
