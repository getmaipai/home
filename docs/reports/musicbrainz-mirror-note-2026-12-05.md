# Offline MusicBrainz mirror: sizes, refresh, licence (MUSIC-DATA-02)

Date: 2026-12-05. Question: could Home look up song facts (titles, artists, tempo hints, lyric-reference song lists) from a local MusicBrainz copy instead of musicbrainz.org?

## Sizes
- The official `musicbrainz-docker` setup recommends 350 GB of disk, 16 GB RAM and 16 threads with the search index, or 100 GB, 4 GB RAM and 2 threads without it (project README, May 2025 release note).
- The search index is a separate download of about 60 GB (compressed Solr backups).
- The database is Postgres; the Docker project tracks the current server version.

## Refresh
- A full data snapshot is published twice a week.
- Hourly replication packets keep a mirror current; musicbrainz-docker runs them from cron after a first manual run. Live updates need a free access token.

## Licence
- The core dump is CC0 (public domain). Derived, edit, editor and stats dumps, and the replication packets, are CC BY-NC-SA 3.0, non-commercial.
- Home is a private family product, so non-commercial use fits; a public build would need the CC0 core only.

## Decision (smallest reasonable)
- Do not build a mirror now. 100 GB to 350 GB and a Postgres service is out of proportion for what Home asks MusicBrainz: at most 3 artist searches a month per style, with a 1 s gap (see the lyric references real-network run, 12 lookups, 5 hits).
- Keep the online lookup opt-in (`music.lyric_references_online`, off by default; listed on the Privacy page as `platform:music-lyric-references`).
- Revisit only if lookups become frequent (tempo, identify, library matching). Then run the mirror on the Stack as a pack, not in Home.

Sources: https://github.com/metabrainz/musicbrainz-docker , https://musicbrainz.readthedocs.io/en/latest/musicbrainz_database/download.html , https://musicbrainz-docs-development.readthedocs.io/en/latest/musicbrainz_database/replication.html
