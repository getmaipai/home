# YouTube thumbnails and channel pictures

How Home keeps video thumbnails and channel avatars from arriving late or going missing, what was compared, and what is still open.

## Compared

| Question | The earlier approach | Chosen |
|---|---|---|
| Who asks the source | The hub, on a miss | The Stack only, behind its limiter and daily image cap |
| Server cache | Disk, 30 days, with weekly background revalidation | Disk, asked again after 30 days, filled only by a picture someone is looking at; the old copy is served if the Stack gives none |
| Browser cache | A 600-picture browser database beside the HTTP cache | `Cache-Control: private, max-age=2592000`, no second store |
| Ahead of the scroll | Idle warming of up to 160 pictures a list | The browser's own lazy loading margin, no warming |
| Retry | One retry after 4 s per avatar | None. A failed picture is not cached, so the next view asks again |
| Missing picture | Letter circle or generated art | The kit's generated tile or icon in the same box, so nothing shifts |

Warming, background revalidation and timed retries all send requests nobody asked for, so they are not used. After one view a picture is
a local file read.

## Where it is

- `backend/src/lib/media/youtubePictures.ts`: disk cache under the `cache` storage class, one request in flight per picture.
- `GET /api/media/youtube/thumb/{videoId}` and `GET /api/media/channel-art/{channelId}`: the gate runs before the cache, so a child is
  refused a picture that is already on disk.

## After a restart

The channels each person was shown are kept with that person's other YouTube choices, so their pictures are served again without a new list.

## Proof

`backend/tests/youtube/parity/picture-cache.test.ts` checks that two requests reach the Stack at most once, that the browser header is 30
days and that a child is refused. `parity/avatars-restart.test.ts` covers a restart, saved cards and an old kept copy. `parity/avatars.test.ts` checks that list rows name only the hub's own picture routes.

## Still open

Each of these needs a change in the shared kit first, except the last.

- A first-letter fallback for avatars (today the kit draws an icon).
- A channel picture in the watch page's channel line and the channel page header.
- Loading the first screenful eagerly at high priority.
- Comment author pictures: the Stack returns none.
