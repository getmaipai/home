# Apps and house (/docs/features/apps)

{/* Generated from features.json by scripts/gen-features.ts. Edit the data, not this file. */}

<FeatureHero
  area={"Apps and house"}
  before={"The everyday "}
  hl={"apps"}
  after={" a home needs, kept in the home."}
  lead={"You ask for the weather, a timer or a backup, and it runs on your own computer."}
  guideHref={"/docs/user/everyday-use/find-and-favorite-your-apps"}
  startHref="/docs/user/start-here/your-first-minutes"
  icon={"<rect x=\"3\" y=\"3\" width=\"7\" height=\"7\" rx=\"1.5\"/><rect x=\"14\" y=\"3\" width=\"7\" height=\"7\" rx=\"1.5\"/><rect x=\"3\" y=\"14\" width=\"7\" height=\"7\" rx=\"1.5\"/><rect x=\"14\" y=\"14\" width=\"7\" height=\"7\" rx=\"1.5\"/>"}
  visual={{"kind":"screen","id":"feat-apps","alt":"The Tools page listing Define, Translate, Joke, Lights On and Timers."}}
  items={["Weather","Weather alerts","Books"]}
/>

## What it does [#what-it-does]

- Ask for the weather in chat and get a small forecast card. <Status kind="Shipped" />
- US weather alerts for your home place reach you as notifications. <Status kind="Shipped" />
- Read books and play audiobooks. Home saves your place and has a sleep timer. <Status kind="Shipped" />
- Play live radio stations, and record one for 15 minutes. <Status kind="Shipped" /> <Status kind="Built on Stack" />
- Turn lights on and off and lock doors from House or chat. <Status kind="Preview" />
- Say it for reminders, alarms and timers. Each has Undo for ten minutes. <Status kind="Shipped" />
- Share files with the family. Deleted files stay in Trash 30 days. <Status kind="Shipped" />
- A backup runs each day, and the owner can restore one. <Status kind="Shipped" />
- See what has an update, apply it, or go back to the old version. <Status kind="Shipped" /> <Status kind="Built on Stack" />
- A bell shows alerts for 30 days, and Telegram can carry them. <Status kind="Shipped" />

## What you know, and what is new [#what-you-know-and-what-is-new]

How Apps and house compares with the apps you use today. Each rating comes from the maker's own documentation. TBD means the maker's documents do not confirm it.

<CompareTable columns={["Google Home","Google Photos"]} rows={[{"what":"Timers by voice or chat, with an app to manage them","home":"Yes","others":["Yes","TBD"]},{"what":"Deleted files kept 30 days before removal","home":"Yes","others":["TBD","Yes"]},{"what":"Turn lights on and off","home":"Preview","others":["Yes","TBD"]},{"what":"Automatic backup","home":"Yes","others":["TBD","Yes"]}]} fair={{"what":"Where they are ahead: Google Home controls many linked smart devices, Google Photos backs up across devices, Both come from a large, polished product team","home":"Not matched","others":["Yes","Yes"]}} />

Last checked 2026-11-28.

## Works with [#works-with]

<IntegrationCards slugs={["home-assistant","uptime-kuma","telegram","mcp-servers"]} />

## Related docs [#related-docs]

<DocCards items={[
  { title: "Getting started", text: "Install Home and sign in.", href: "/docs/user/start-here/your-first-minutes" },
  { title: "Apps and house guide", text: "Step by step, with screenshots.", href: "/docs/user/everyday-use/find-and-favorite-your-apps" },
  { title: "House", text: "Lights, locks and rooms.", href: "/docs/user/media-and-more/house" },
]} />

## More features [#more-features]

<FeatureCards slugs={["chat","voice","pictures"]} />
