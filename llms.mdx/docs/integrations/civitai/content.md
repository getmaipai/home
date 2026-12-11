# Civitai (/docs/integrations/civitai)

{/* Generated from integrations.json by scripts/gen-integrations.ts. Edit the data, not this file. */}

<IntegrationHero
  name={"Civitai"}
  category={"Models and styles"}
  before={"A bigger shelf of "}
  hl={"styles"}
  after={"."}
  lead={"An admin can search Civitai for styles and add them next to the ones from Hugging Face."}
  status={"Shipped"}
  guideHref={"/docs/user/everyday-use/make-and-edit-pictures"}
  icon={"<rect x=\"3\" y=\"4\" width=\"18\" height=\"16\" rx=\"2\"/><circle cx=\"9\" cy=\"10\" r=\"2\"/><path d=\"M21 16l-5-5-9 9\"/>"}
  items={["Searches Civitai for picture and video styles when an admin asks","Each style shows what it is, its licence and its size before you add it","If Civitai marks a style adult, it stays locked until you unlock the tab"]}
/>

## What it does [#what-it-does]

- Searches Civitai for picture and video styles when an admin asks.
- Each style shows what it is, its licence and its size before you add it.
- If Civitai marks a style adult, it stays locked until you unlock the tab.

## What you need [#what-you-need]

- **Account:** None for most downloads.
- **Token or key:** A free Civitai key for the downloads that ask for one, kept private and never shown again.
- **Who switches it on:** An admin controls it under Settings, Pictures, videos and music, Styles, Where styles come from.

## What it sends out [#what-it-sends-out]

This one leaves your home network.

- **Where to:** Civitai (civitai.com).
- **What:** The search an admin types, the style requested, and your home's internet address. Nothing anyone in the house said, asked or saved.
- **When:** Off until an admin switches it on. After that, only when an admin searches or adds a style.

Every outside connection is listed on the [Privacy page](/docs/user/privacy-and-safety/what-never-leaves). An admin can see the live list in the [privacy audit](/docs/admin/look-after-it/privacy-audit).

## Status [#status]

<Status kind="Shipped" /> Works today. Off until an admin switches it on. Only admins add styles.

## Docs [#docs]

<DocCards items={[
  { title: "Make and edit pictures", text: "Step by step.", href: "/docs/user/everyday-use/make-and-edit-pictures" },
]} />

## More integrations [#more-integrations]

<IntegrationCards slugs={["mcp-servers","home-assistant","uptime-kuma"]} />
