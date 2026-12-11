# Search and reference (/docs/features/search)

{/* Generated from features.json by scripts/gen-features.ts. Edit the data, not this file. */}

<FeatureHero
  area={"Search and reference"}
  before={"Answers that "}
  hl={"show"}
  after={" their sources."}
  lead={"You can ask a question and see which pages the answer came from, even with the internet off."}
  guideHref={"/docs/user/everyday-use/ask-it-to-look-something-up"}
  startHref="/docs/user/start-here/your-first-minutes"
  icon={"<circle cx=\"11\" cy=\"11\" r=\"7\"/><path d=\"M21 21l-5-5\"/>"}
  visual={{"kind":"illustration","alt":"Drawn illustration of Search and reference"}}
  items={["Sourced research","Unsupported claims flagged","Offline Wikipedia"]}
/>

## What it does [#what-it-does]

- Answers carry numbered links to the pages they read. <Status kind="Shipped" /> <Status kind="Built on Stack" />
- A sentence its sources do not back is marked not confirmed. <Status kind="Shipped" /> <Status kind="Built on Stack" />
- Read Wikipedia from a copy on your own computer. <Status kind="Shipped" />
- Save Wikipedia articles to your own list. <Status kind="Shipped" />
- Read dictionaries, health and how-to books saved on your hub. <Status kind="Shipped" />
- An admin picks how much to keep, from short intros to everything. <Status kind="Shipped" />
- The model searches when a question needs it, no button. <Status kind="Shipped" />
- Point Home at your own SearXNG or use DuckDuckGo. <Status kind="Shipped" />

## What you know, and what is new [#what-you-know-and-what-is-new]

How Search and reference compares with the apps you use today. Each rating comes from the maker's own documentation. TBD means the maker's documents do not confirm it.

<CompareTable columns={["Perplexity","Kiwix"]} rows={[{"what":"Answers link their sources","home":"Yes","others":["Yes","TBD"]},{"what":"Search the live web","home":"Yes","others":["Yes","No"]},{"what":"Read Wikipedia with no internet","home":"Yes","others":["TBD","Yes"]}]} fair={{"what":"Where they are ahead: Perplexity lets Pro users pick from several top models, Kiwix has free phone apps, Kiwix holds all of Wikipedia offline","home":"Not matched","others":["Yes","Yes"]}} />

Last checked 2026-11-28.

## Related docs [#related-docs]

<DocCards items={[
  { title: "Getting started", text: "Install Home and sign in.", href: "/docs/user/start-here/your-first-minutes" },
  { title: "Search and reference guide", text: "Step by step, with screenshots.", href: "/docs/user/everyday-use/ask-it-to-look-something-up" },
  { title: "What stays in the house", text: "What a search sends out, and what it does not.", href: "/docs/user/privacy-and-safety/what-stays-in-the-house" },
]} />

## More features [#more-features]

<FeatureCards slugs={["memory","family","companions"]} />
