# Cover Art Archive (/docs/integrations/cover-art-archive)

{/* Generated from integrations.json by scripts/gen-integrations.ts. Edit the data, not this file. */}

<IntegrationHero
  name={"Cover Art Archive"}
  category={"Music and media data"}
  before={"Albums with their real "}
  hl={"covers"}
  after={"."}
  lead={"When an album has no art in its files or folder, Home fetches its front cover and keeps the picture on your computer."}
  status={"Shipped"}
  guideHref={"/docs/user/media-and-more/music-and-radio"}
  icon={"<rect x=\"3\" y=\"3\" width=\"18\" height=\"18\" rx=\"3\"/><circle cx=\"12\" cy=\"12\" r=\"4\"/>"}
  items={["Fetches the front cover of an album that has no art of its own","Never replaces art that is already in your files or folders","Keeps the picture on your computer. Other albums show a generated cover"]}
/>

## What it does [#what-it-does]

- Fetches the front cover of an album that has no art of its own.
- Never replaces art that is already in your files or folders.
- Keeps the picture on your computer. Other albums show a generated cover.

## What you need [#what-you-need]

- **Account:** None. No account and no key.
- **Token or key:** None.
- **Who switches it on:** An admin controls it under Settings, Pictures, videos and music, Music, Fetch album covers from the Cover Art Archive.

## What it sends out [#what-it-sends-out]

This one leaves your home network.

- **Where to:** The Cover Art Archive.
- **What:** The album's public MusicBrainz id and your home's internet address. Nothing about your home or your listening.
- **When:** In the background, never while a song plays. Covers already kept stay when you turn it off.

Every outside connection is listed on the [Privacy page](/docs/user/privacy-and-safety/what-never-leaves). An admin can see the live list in the [privacy audit](/docs/admin/look-after-it/privacy-audit).

## Status [#status]

<Status kind="Shipped" /> Works today for songs matched to MusicBrainz. On by default, and an admin can turn it off.

## Docs [#docs]

<DocCards items={[
  { title: "Play music and radio", text: "Step by step.", href: "/docs/user/media-and-more/music-and-radio" },
]} />

## More integrations [#more-integrations]

<IntegrationCards slugs={["wikimedia","hugging-face","civitai"]} />
