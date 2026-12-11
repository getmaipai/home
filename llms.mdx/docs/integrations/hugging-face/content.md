# Hugging Face (/docs/integrations/hugging-face)

{/* Generated from integrations.json by scripts/gen-integrations.ts. Edit the data, not this file. */}

<IntegrationHero
  name={"Hugging Face"}
  category={"Models and styles"}
  before={"More looks for your "}
  hl={"pictures"}
  after={" and video."}
  lead={"An admin can search Hugging Face for styles, read what each one is, and add it. A style gives pictures and videos a look, like old film or clay."}
  status={"Shipped"}
  guideHref={"/docs/user/everyday-use/make-and-edit-pictures"}
  icon={"<rect x=\"3\" y=\"4\" width=\"18\" height=\"16\" rx=\"2\"/><circle cx=\"9\" cy=\"10\" r=\"2\"/><path d=\"M21 16l-5-5-9 9\"/>"}
  items={["Browse styles searches Hugging Face for new picture and video looks","Each style shows what it is, its licence and its size before you add it","Adult-only styles stay locked until an adult unlocks the tab"]}
/>

## What it does [#what-it-does]

- Browse styles searches Hugging Face for new picture and video looks.
- Each style shows what it is, its licence and its size before you add it.
- Adult-only styles stay locked until an adult unlocks the tab.
- Some downloads also pull in models, such as the video-from-pictures adapter.

## What you need [#what-you-need]

- **Account:** None for most styles. Styles that ask you to accept terms need a free Hugging Face account.
- **Token or key:** A free read token for those styles, saved under Settings, AI, Advanced.
- **Who switches it on:** An admin adds styles under Settings, Pictures, videos and music, Styles.

## What it sends out [#what-it-sends-out]

This one leaves your home network.

- **Where to:** Hugging Face (huggingface.co).
- **What:** The search an admin types, the name of the file, and your home's internet address. Nothing anyone in the house said, asked or saved.
- **When:** Off until an admin switches it on. After that, only when an admin searches or adds a style.

Every outside connection is listed on the [Privacy page](/docs/user/privacy-and-safety/what-never-leaves). An admin can see the live list in the [privacy audit](/docs/admin/look-after-it/privacy-audit).

## Status [#status]

<Status kind="Shipped" /> Works today. Only admins add styles.

## Docs [#docs]

<DocCards items={[
  { title: "Make and edit pictures", text: "Step by step.", href: "/docs/user/everyday-use/make-and-edit-pictures" },
  { title: "Make short videos", text: "Step by step.", href: "/docs/user/everyday-use/make-short-videos" },
]} />

## More integrations [#more-integrations]

<IntegrationCards slugs={["civitai","mcp-servers","home-assistant"]} />
