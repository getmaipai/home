# MusicBrainz (/docs/integrations/musicbrainz)

{/* Generated from integrations.json by scripts/gen-integrations.ts. Edit the data, not this file. */}

<IntegrationHero
  name={"MusicBrainz"}
  category={"Music and media data"}
  before={"Know which song is "}
  hl={"which"}
  after={"."}
  lead={"Home matches each song in your library to its public MusicBrainz record. That match unlocks song facts, artist photos and album covers."}
  status={"Shipped"}
  guideHref={"/docs/user/media-and-more/music-and-radio"}
  icon={"<path d=\"M9 18V5l11-2v13\"/><circle cx=\"6\" cy=\"18\" r=\"3\"/><circle cx=\"17\" cy=\"16\" r=\"3\"/>"}
  items={["Finds the public MusicBrainz id for each song in your library","Runs in the background, about one song a second, never while a song plays","The id is what the Cover Art Archive and Wikimedia lookups use"]}
/>

## What it does [#what-it-does]

- Finds the public MusicBrainz id for each song in your library.
- Runs in the background, about one song a second, never while a song plays.
- The id is what the Cover Art Archive and Wikimedia lookups use.

## What you need [#what-you-need]

- **Account:** None. No account and no key.
- **Token or key:** None.
- **Who switches it on:** An admin controls it under Settings, Pictures, videos and music, Music, Match my songs to MusicBrainz.

## What it sends out [#what-it-sends-out]

This one leaves your home network.

- **Where to:** MusicBrainz (musicbrainz.org).
- **What:** Each library song's title, artist, album and track number, plus your home's internet address. No name, account or listening history.
- **When:** In the background while the setting is on. Turning it off stops new lookups, and ids already found stay.

Every outside connection is listed on the [Privacy page](/docs/user/privacy-and-safety/what-never-leaves). An admin can see the live list in the [privacy audit](/docs/admin/look-after-it/privacy-audit).

## Status [#status]

<Status kind="Shipped" /> Works today. On by default, and an admin can turn it off.

## Docs [#docs]

<DocCards items={[
  { title: "Play music and radio", text: "Step by step.", href: "/docs/user/media-and-more/music-and-radio" },
]} />

## More integrations [#more-integrations]

<IntegrationCards slugs={["cover-art-archive","wikimedia","hugging-face"]} />
