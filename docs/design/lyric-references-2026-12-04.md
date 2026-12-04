# Lyric style references for the song writer (2026-12-04)

**Status:** owner exception granted in chat 2026-12-04 (see `docs/THIRD-PARTY-SERVICES.md`, MEDIA-DETAIL-04). Design only; build follows the architect verdict.

## Problem

Home's lyric writer (`backend/src/lib/music/lyricsWriter.ts`) is one pass of a local model. The owner rated every lyric set from the blind tests as poor (stock imagery, weak rhyme). The writer has no real examples of what good lyrics in a genre look like.

## Decision

The writer gets a **style profile** measured from real lyrics of similar songs. The profile is numbers and short paraphrased guidance, never the lyric text. The same profile is the yardstick for scoring a draft against the references.

## Where reference songs come from

1. **The household Library (no new traffic).** Tracks whose genre tags match the request and that already have stored words (`libraryAlign.ts`, Library lyrics scan). Words come from the existing local store.
2. **A fixed reference set per genre (owner direction 2026-12-04).** Each supported genre lists three well-known artists in a data file (for metal, three thrash-metal acts). Home asks MusicBrainz for a few recordings of each artist, then uses `lookupLyrics` (lrclib.net) for each. The artist names are lookup keys only: they never enter a prompt, a draft, a result, a log line or a screen. The writer's existing rule against naming artists stays.
3. **Similar songs by tag (fallback when a genre has no list) (new, off by default until the owner turns it on).** A request names a genre or mood, never an artist. Home asks MusicBrainz for a handful of well-known recordings with that tag, then uses the existing `lookupLyrics` (lrclib.net) for each. Result text is held in memory for the length of one writing run and thrown away.

## What is measured (the profile)

Per section type: mean and spread of syllables per line, line count, rhyme scheme and rhyme density (CMUdict), repetition of the hook, share of concrete nouns, point of view, share of second person, length in words per second of audio. The profile is a small JSON object stored with the writing run, not the source text.

## How the writer uses it

- The prompt carries the profile as plain guidance ("verses of 8 lines, 8 to 10 syllables, AABB, one repeated hook line") and the existing no-cliche list. No reference text, titles or artist names go into the prompt or the result.
- A deterministic check scores the draft against the profile (rhyme, syllables, hook). Failing lines are regenerated (up to three rounds), then the best of four drafts wins.

## Limits and safety

- Text of looked-up lyrics is never stored, logged, shown, returned by any API or sent to the engine. Only the profile persists.
- No lookup for a child's profile, none for a song made at home (existing rule), none when `music.lyrics_online` is off.
- One lookup per song ever (existing lifetime limit); a profile may be reused for a genre for 30 days.
- Pace: the existing one a second across the household; refusals follow the existing stop rule.
- Zero phone-home otherwise: the song idea and the person's words never leave the home. Only a genre tag or the name of a fixed-list artist goes to MusicBrainz, and the title and artist of a public recording go to lrclib.net, the same shape as MEDIA-DETAIL-03. The privacy page names both services while the setting is on.

## Built in steps

1. Profile measurement and scoring, local, over Library lyrics only (no new traffic).
2. Writer pipeline: plan, draft, check, regenerate, best of four (replaces the one-shot writer behind the existing `writeSong` signature).
3. Reference lookup (artist lists per genre, tag fallback) through MusicBrainz and lrclib.net, behind a new household switch, off by default.

The draft is also scored against the references: each new song is compared with the three reference profiles, and the score (rhyme, line length, imagery mix, hook use) appears in the writing run record, not in the lyric. Reference scores are keyed by anonymous index (reference 1, 2, 3), never by artist or song name.

## Supersedes

Step 2 replaces the body of `writeSong` in `backend/src/lib/music/lyricsWriter.ts` (one local-model pass, P2 of the 2026-12 music audit) with a plan, draft, check, regenerate and best-of-four pipeline. The exported `writeSong` signature and the `writeSongLyrics` wrapper stay, so callers (`routes/music.ts`, `tool.ts`) do not change. The one-shot prompt text is retired.

## Reuse check (platform principle 6)

- **Rhyme and syllables:** considered RiTa.js (used by a published lyric-generation paper; a large general text library), the Python `pronouncing` package (wrong runtime for the backend) and the `cmu-pronouncing-dictionary` npm package (the CMU dictionary data only). Chosen: the CMU dictionary data as a downloaded dependency plus about 150 lines of our own rhyme-tail and syllable rules, because RiTa brings a tokenizer, a lexicon and rule engines we do not use, and none of them scores a draft against a measured profile.
- **Similar songs and lyrics:** reuse the existing `lookupLyrics` (lrclib.net) and the Library lyrics store; MusicBrainz is the only new service and is the standard open tag index. No song-similarity model was found that runs locally and returns songs; tag search is the cheapest option.
- **Judge and drafts:** reuse `complete("chat", ...)`; no new model.
- **Cliche list:** our own short list in the repo (about 60 entries); no maintained open list was found.
- **Not hand-built:** no new UI. The household switch uses the existing Settings pattern.
