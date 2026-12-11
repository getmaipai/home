# Wikimedia (/docs/integrations/wikimedia)

{/* Generated from integrations.json by scripts/gen-integrations.ts. Edit the data, not this file. */}

<IntegrationHero
  name={"Wikimedia"}
  category={"Music and media data"}
  before={"Know the "}
  hl={"artist"}
  after={" behind the song."}
  lead={"For artists you have songs by, Home keeps one photo, a short bio and a short fact on your computer."}
  status={"Shipped"}
  guideHref={"/docs/user/media-and-more/music-and-radio"}
  icon={"<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18\"/>"}
  items={["Keeps one photo, a short bio and a short fact for each artist","Never runs for an artist under 18","Works in the background, never while a song plays"]}
/>

## What it does [#what-it-does]

- Keeps one photo, a short bio and a short fact for each artist.
- Never runs for an artist under 18.
- Works in the background, never while a song plays.
- Without it, artists show the generated cover instead.

## What you need [#what-you-need]

- **Account:** None. No account and no key.
- **Token or key:** None.
- **Who switches it on:** An admin controls it under Settings, Pictures, videos and music, Music, Show facts and photos from Wikimedia.

## What it sends out [#what-it-sends-out]

This one leaves your home network.

- **Where to:** Wikidata, Wikipedia and Wikimedia Commons, run by the Wikimedia Foundation.
- **What:** Linked public ids and a page title, plus your home's internet address. No song title, listening history, name or account.
- **When:** In the background after MusicBrainz matches a song, at about one recording a second.

Every outside connection is listed on the [Privacy page](/docs/user/privacy-and-safety/what-never-leaves). An admin can see the live list in the [privacy audit](/docs/admin/look-after-it/privacy-audit).

## Status [#status]

<Status kind="Shipped" /> Works today for songs matched to MusicBrainz. On by default, and an admin can turn it off.

## Docs [#docs]

<DocCards items={[
  { title: "Play music and radio", text: "Step by step.", href: "/docs/user/media-and-more/music-and-radio" },
]} />

## More integrations [#more-integrations]

<IntegrationCards slugs={["hugging-face","civitai","mcp-servers"]} />
