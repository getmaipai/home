# Uptime Kuma (/docs/integrations/uptime-kuma)

{/* Generated from integrations.json by scripts/gen-integrations.ts. Edit the data, not this file. */}

<IntegrationHero
  name={"Uptime Kuma"}
  category={"Smart home and monitoring"}
  before={"Ask what is "}
  hl={"up"}
  after={" and what is down."}
  lead={"If you run Uptime Kuma, an adult can ask chat whether anything is down right now. Home only looks and never changes anything."}
  status={"Preview"}
  guideHref={"/docs/user/everyday-use/ask-the-assistant-to-act"}
  icon={"<path d=\"M3 12h4l3-8 4 16 3-8h4\"/>"}
  items={["An adult asks if anything is down and chat answers from your status page","Shows each monitor, whether it is up and its uptime over the last day","Read only. It never changes anything on your server"]}
/>

## What it does [#what-it-does]

- An adult asks if anything is down and chat answers from your status page.
- Shows each monitor, whether it is up and its uptime over the last day.
- Read only. It never changes anything on your server.

## What you need [#what-you-need]

- **Account:** An Uptime Kuma server on your home network with a public status page.
- **Token or key:** No token. Home reads the status page.
- **Who switches it on:** An admin would add the server once a Settings screen exists. Only owners, admins and adults can ask. Children and teens never see it.

## What it sends out [#what-it-sends-out]

This one stays inside your home.

- **Where to:** Your own Uptime Kuma, on your home network.
- **What:** A request for the status page. Uptime Kuma is told nothing about who asked. Nothing goes to the internet.
- **When:** Only when an adult asks.

Every outside connection is listed on the [Privacy page](/docs/user/privacy-and-safety/what-never-leaves). An admin can see the live list in the [privacy audit](/docs/admin/look-after-it/privacy-audit).

## Status [#status]

<Status kind="Preview" /> The chat tool is built. There is no Settings screen to connect a server yet.

## Docs [#docs]

<DocCards items={[
  { title: "Ask the assistant to act", text: "Step by step.", href: "/docs/user/everyday-use/ask-the-assistant-to-act" },
]} />

## More integrations [#more-integrations]

<IntegrationCards slugs={["telegram","musicbrainz","cover-art-archive"]} />
