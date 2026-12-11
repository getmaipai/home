# Chat (/docs/features/chat)

{/* Generated from features.json by scripts/gen-features.ts. Edit the data, not this file. */}

<FeatureHero
  area={"Chat"}
  before={"Chat that "}
  hl={"remembers"}
  after={", then does the work."}
  lead={"You talk, Home remembers what matters, asks before it changes things, and lets you take it back."}
  guideHref={"/docs/user/everyday-use/send-a-message"}
  startHref="/docs/user/start-here/your-first-minutes"
  icon={"<path d=\"M21 12a8 8 0 0 1-11.5 7.2L4 20l1-4.5A8 8 0 1 1 21 12z\"/>"}
  visual={{"kind":"screen","id":"chat-empty","alt":"The Chat page: New chat, a suggestion row and the Send a message box."}}
  items={["Memory","Save by hand","Thinking folded"]}
/>

## What it does [#what-it-does]

- Remembers useful facts and shows each one as a chip you can forget. <Status kind="Shipped" /> <Status kind="Built on Stack" />
- Tap Remember this under any reply to keep it. <Status kind="Shipped" />
- Thinking stays folded, then shows 'Thought for 12s' you can open. <Status kind="Shipped" /> <Status kind="Built on Stack" />
- Pick Instant, Thinking or Max on models that can switch. <Status kind="Preview" /> <Status kind="Built on Stack" />
- Asks you to say yes before it does anything bigger. <Status kind="Shipped" />
- Tap Undo within 10 minutes to take back a reminder or list change. <Status kind="Shipped" />
- Group chats about one thing in a project, and drag chats in. <Status kind="Preview" />
- Incognito chats are temporary, never saved, never remembered, never in projects. <Status kind="Shipped" />

## What you know, and what is new [#what-you-know-and-what-is-new]

How Chat compares with the apps you use today. Each rating comes from the maker's own documentation. TBD means the maker's documents do not confirm it.

<CompareTable columns={["ChatGPT","Claude"]} rows={[{"what":"Runs on your own computer, so chats never leave home","home":"Yes","others":["No","No"]},{"what":"Child, teen, adult and guest profiles on one shared account","home":"Yes","others":["No","No"]},{"what":"Pictures, songs and video made from the chat","home":"Yes","others":["Partial","No"]},{"what":"See and delete single memories","home":"Yes","others":["Yes","Yes"]},{"what":"A temporary chat that skips memory","home":"Yes","others":["Yes","Yes"]}]} fair={{"what":"Where they are ahead: very large cloud models, polished phone apps, no computer of your own to set up","home":"Not matched","others":["Yes","Yes"]}} />

Last checked 2026-11-28.

## Related docs [#related-docs]

<DocCards items={[
  { title: "Getting started", text: "Install Home and sign in.", href: "/docs/user/start-here/your-first-minutes" },
  { title: "Chat guide", text: "Step by step, with screenshots.", href: "/docs/user/everyday-use/send-a-message" },
  { title: "Private by default", text: "What stays in the house and what never leaves.", href: "/docs/user/privacy-and-safety/what-never-leaves" },
]} />

## More features [#more-features]

<FeatureCards slugs={["voice","pictures","video"]} />
