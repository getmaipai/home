# Long lists of media: search, pages, incremental updates

**MEDIA-SCALE-01.** A show can have 3,000 episodes, a library 50,000 songs. The same four techniques serve every kind of media
(episodes, songs, videos, books). A screen never invents its own; it calls these.

## 1. Search by words: one full-text index

`media_items_fts` (migration 0220) is an SQLite FTS5 index over `title`, `subtitle`, `artist`, `album` and `description` of every
`media_items` row. It is an external-content table: it stores postings, not a second copy of the text, and triggers keep it in step
(only a change to those five columns touches it).

- `wordsOf(text)`: letters and digits, lower case, accents removed. `ftsQueryFor(text)`: each word quoted and open-ended (`"wis"*`), all required.
  Nothing typed is ever FTS syntax.
- `searchItemIds(text, { kinds, limit })` in `backend/src/lib/media/scale.ts`: ranked ids, a title hit above an artist/show hit above a notes hit,
  newest first within a rank. It returns ids only. **The caller reads them through `queryItems`** (so age band, adult lock, ratings and
  visibility gates all apply) and keeps the rank order. Never return a row from the index directly.
- Words match from their start (`wis up liv` finds "Wish Upon LIVE"), not from the middle of a word.

## 2. Pages by position (keyset), not by count

`media_items.published_at` is a database-computed column (publish date from `external`, else `added_at`), indexed with the container
and the id: `(source_id, published_at, id)` and `(kind, published_at, id)`.

- `pageItems(person, appId, { where, sort: "newest" | "oldest", after, limit })` returns `{ items, next }`. `next` is an opaque cursor
  (the last item's date and id) or `null` at the end. Page 40 costs what page 1 costs, and an item added or removed while someone scrolls never
  repeats or skips another.
- It goes through `queryItems`, so the gates are the same; when gates hide rows it keeps reading until the page is full or the list ends.
- A new list screen: put the container in `where`, show `limit` rows, send `next` back as `after`.

## 3. Updates write only what changed

`ingestPodcastFeed` reads the show's stored rows once, compares the columns in `SAME_COLUMNS`, writes only new or changed rows, all in one
transaction. A feed that did not change costs one read and no writes. Only a feed's newest `NEW_EPISODE_WINDOW` (20) episodes count as new
(auto-download, notices, ad analysis); an old back catalogue arrives silently.

## 4. Showing long lists

Rows draw only while on screen (`content-visibility` on the kit's row). A list that can be long asks for pages and appends as the person scrolls
(see the kit's `paging` option). Strings the list does not show (full notes) stay out of list rows.

## Using it for music, videos, books

Add a column or an index only if the new list pages by something other than date (title, track number): the pattern is the same
keyset `(sort column, id)` with a matching index. Search needs nothing new: `searchItemIds(text, { kinds: ["track"] })`.
