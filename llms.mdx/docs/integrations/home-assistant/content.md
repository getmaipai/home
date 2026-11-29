# Home Assistant (/docs/integrations/home-assistant)

{/* Generated from integrations.json by scripts/gen-integrations.ts. Edit the data, not this file. */}

<IntegrationHero
  name={"Home Assistant"}
  category={"Smart home and monitoring"}
  before={"Run your house from "}
  hl={"chat"}
  after={"."}
  lead={"Connect your own Home Assistant and Home can turn lights on and off, lock doors, run scenes and set schedules."}
  status={"Shipped"}
  guideHref={"/docs/user/media-and-more/house"}
  icon={"<path d=\"M3 11l9-8 9 8\"/><path d=\"M5 10v10h14V10\"/>"}
  items={["Turn lights on and off by room or by name","Lock and unlock doors. Locks ask you to confirm first","Run a scene with one tap or one sentence"]}
/>

## What it does [#what-it-does]

- Turn lights on and off by room or by name.
- Lock and unlock doors. Locks ask you to confirm first.
- Run a scene with one tap or one sentence.
- Adults can schedule an action for a set time. Home lists and cancels the schedules it made.
- Every action shows an Undo button.

## What you need [#what-you-need]

- **Account:** A Home Assistant you already run at home.
- **Token or key:** Its address and an access token, entered once.
- **Who switches it on:** An owner or admin connects it under Settings, House. They then choose, for each person, None, See or Control on each room and device.

## What it sends out [#what-it-sends-out]

This one stays inside your home.

- **Where to:** Your own Home Assistant, on your home network.
- **What:** One command at a time (a light, a scene, a lock) and a read of the device afterward to check it worked. Nothing goes to the internet.
- **When:** Only when someone you allowed asks, or an adult schedules an action.

Every outside connection is listed on the [Privacy page](/docs/user/privacy-and-safety/what-never-leaves). An admin can see the live list in the [privacy audit](/docs/admin/look-after-it/privacy-audit).

## Status [#status]

<Status kind="Shipped" /> Works today once an owner or admin connects it.

## Docs [#docs]

<DocCards items={[
  { title: "Control your house", text: "Step by step.", href: "/docs/user/media-and-more/house" },
  { title: "Ask the assistant to act", text: "Step by step.", href: "/docs/user/everyday-use/ask-the-assistant-to-act" },
]} />

## More integrations [#more-integrations]

<IntegrationCards slugs={["uptime-kuma","telegram","musicbrainz"]} />
