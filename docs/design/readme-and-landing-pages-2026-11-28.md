# README and landing pages: design record (2026-11-28)

How the READMEs, the org profile and the public landing pages for MaiPai Home and MaiPai Stack are shaped, what they say, and why.
Scope: public front doors only. User, admin and developer documentation is not covered and is not changed by this work.
The clickable mockup is in [docs-site-mockup-2026-11-28/](docs-site-mockup-2026-11-28/index.html) (open `index.html`, `stack.html`, `podcasts.html`).

## Who it is for

- **Home** is for one person or a whole household. It is built with a family in mind, and it works just as well for one person who wants everything private and in one place.
- **Stack** is the foundation under Home, and it stands on its own. Anyone who runs local AI hits the same problems at any size: what to run, how to run it, how to tune it, how to keep it from crashing, how to run one job without slowing another, where the logs are, who to ask. Stack solves those once, for two people or twenty, one model or many.
- A reader who says "this is too much for me" is answered by optionality, not by arguing. Every part is optional. You can start with chat alone and turn on the rest later.

## The messages, in order of importance

### Home

1. **Yours alone or shared.** "Your own AI, at home. For just you or everyone." The lead starts with the person, then adds profiles, ratings and child safety "when others join".
2. **Every part is optional.** Start with chat, turn on what you use. The landing page shows this as a panel of switches.
3. **The best features of today's apps, in one place, each one pushed further.** Card pattern: "From [app]", what Home does, then "We added" what goes past it.
4. **The annoyances are gone.** No juggling apps, logins or subscriptions. Chips: no ads, no upsells, no tracking, no paywalls (see "Claims we must keep true").
5. **Private by default.** Nothing leaves the computer unless the person switches something on.
6. **Built on Stack.** One line on each feature page and one band on the landing page. Not worded as a hurdle.

### Stack

1. **The foundation for local AI, at any size.** Headline: "Local AI without the homework." Label above it: "The foundation for local AI, at any size."
2. **The newcomer's questions, answered.** Ten rows: which models, how to install, how to tune, how to stop crashes, how to run one without slowing another, how to give one job full power and keep the rest light, where the logs are, how to ask, how to connect other apps, how to update safely. The first row is "I only want simple chat. Why do I need this?"
3. **The same Stack at every size.** One person or many, one model or many, simple chat or heavy video, one computer or two.
4. **Bring your own front end (goal, decided 2026-11-28: build app keys).** Stack speaks the OpenAI format on one local address, but today every request needs Home's token, so other apps cannot use it yet. Keys for other apps are planned (`docs/plans/admin-and-standalone` in the Stack repo) and now a job. Until they ship, the Stack site and README say only what is true today. We name no third-party front end until one is tested.
5. **Home is the first app built on it.** A promotion section, framed as one example.
6. Stack does not promote models. Models are a setting, not the pitch.

## Page structure

| Page | Job |
|---|---|
| Landing | Say what it is in a headline, show a picture, give the install command, then point to the features. |
| Features index | A card per feature area: icon, title, one line, "Read about X". |
| Feature page | Breadcrumb, highlighted-word headline, lead, a primary "Read the X guide" button beside "Get started", a mock on the right, "What it does" with status badges, "What you know, and what is new" (the comparison), related docs, more features. |
| Getting started | Three numbered steps with a time estimate, each linking to a user-docs page. |

- Home has 12 feature areas: Chat, Voice, Pictures, Video and films, Music, Podcasts, News, Search and reference, Memory, Family and safety, Companions and robot, Apps and house.
- Stack has 7: Setup, Memory and tiers, The queue, Health and logs, The Helper, Connect your apps, Updates and rollback.
- The old "Topics" word is gone. Both products say **Features** in the nav, the breadcrumb and the index.
- Header: logo, Features, Docs, the sister product, a **GitHub repo link**, a light/dark toggle, "Get started". No blog until there is one.
- The star count shows next to the GitHub link only above a threshold (start at 100). The number is read at build time and baked in, so a visitor's browser never calls GitHub. A failed lookup shows no number.
- An announcement banner sits above the header on each landing page (Home: what is new; Stack: its pre-1.0 status).
- A Sponsors section with logo slots and a "Become a sponsor" button sits near the bottom of each landing page. The list is one shared file for both sites.
- Each feature page links into the user docs (Getting started, the feature's guide, a tour page). The landing page does the same in "Start in three steps".
- The comparison lives on each feature page, up to eight rows, with the features only we have among them (each rival cell comes from the maker's own docs, and a row where every rival is unconfirmed is dropped), because one large table is too much to read. The README keeps a short "familiar, then further" list instead of the old 21-row table. The full mapping is kept below so nothing is lost.

## Wording rules

- Headline: plain, one phrase highlighted. Examples: "Podcasts that skip what you skip." "Chat that remembers, then does the work."
- Lead: one or two sentences, the person first. No "built for families" opening on Home.
- Use "Built on MaiPai Stack", not "Requires". A status badge still says "Built on Stack" on features that need its engines, because it is true and the reader should know.
- Status badges: **Shipped**, **Planned**. A feature is Planned until it is landed. Ad skip is Planned.
- Comparison columns: what matters, Home, two named alternatives. Rows are short facts. Rate another product only where its own docs say so, and date the check.
- "We added" lines state a real, shipped capability, never a hope.
- Org rules apply: no em dashes, no emoji, no filler words, no exclamation points, American spelling. Error and fine-print lines say what happened and what to do.
- Do not repeat a phrase across cards. Titles stand alone: "Private by default", "Everything in one place", "No per-use fees".

## Visual rules

- Our own palette: cyan for Home, orange for Stack, from `brand/README.md`. Tokens only. System fonts, nothing fetched from outside. Dark and light for every page and image.
- Line icons from one set, drawn inline. Cards lift on hover. Generous spacing, rounded corners, soft shadows.
- Screens in mocks come from the seeded demo household. Drawn mocks (switch panel, queue lanes, memory bar, health list) are labeled as illustrations until they match a real screen.
- The READMEs keep to the org budget: about 100 to 150 lines, two images at most, four badges at most.

## Claims we must keep true

Check each against the code or the docs before it is published. Cut it if it cannot be shown.

- **No tracking.** True while the zero phone-home rule holds (`docs/PRIVACY.md`).
- **No ads, no paywalls, no upsells.** True of the software. A podcast can still carry its own ads, which is why ad skip is on the list as Planned.
- **No nagging.** Vague. Dropped unless a specific behavior backs it.
- **No per-use fees.** Say "on your own hardware". The computer still costs money.
- **Every part is optional.** Stack lets you turn features on and off (its README). Confirm the same is true in Home before the Home landing page ships.
- **Queue behavior** (fair turns, short jobs ahead of long ones, retries) and per-feature Standard, Boost and Max: check against Stack code and docs before any page says so.
- **Competitor facts** ("From Spotify DJ" and similar): rate only what the maker's own docs say, and date it. Naming a product is fine; imitating its look is not (`docs/TRADEMARKS.md`).
- **OpenAI-format address:** the format is documented in `stack/docs/integrations.md`, but every POST needs Home's token today. Do not say "any client works" until app keys ship. Not yet tested with any named third-party front end.

## How we got here

- **Docs system.** Fumadocs, as a static export on our own host, chosen 2026-10-07 after the default look of the earlier docs site was rejected. It must pass four checks: licence, AGPL fit, download-don't-vendor, and no outside requests. Hosted search, hosted content sources and the AI chat add-on are out. Static search, `llms.txt` and copy-as-Markdown stay.
- **Shared kit.** One package, `@maipai/docs-kit` in `commons`, holds the theme, nav, landing blocks, status badges and the sponsor list, so both sites stay one definition (platform principle 1).
- **Comparison per feature, not one table.** One big table was too much for a reader.
- **Stack's pitch changed twice.** First "engine room behind Home", which undersold it. Then models and queueing, which were features, not the point. Then the maker's own experience: the questions a newcomer cannot answer. The foundation framing came last and covers all of them.
- **Home's pitch changed twice.** First family first, which read as family only. Then "just you or everyone", with optionality made visible.
- **Wording trims.** "Made for families. Just as good for one." was awkward and became "For just you, or the whole household." A repeated "Why go solo" prefix was removed from the benefit cards.

## Process

- **Publishing is manual for now.** GitHub limits how many times workflows can run, so READMEs and the static pages are updated by hand, in the same commit as the change they describe. No push-triggered workflow in a private repo.
- **Separate jobs, each its own session and branch.** (1) This record and the Home README. (2) The Stack README. (3) The org profile and canonical copy in `.github`. (4) The shared docs kit and the Home and Stack landing pages. (5) The feature data file and the feature pages.
- The canonical copy in `.github/brand/COPY.md` is the source for descriptions. It must change first. Its current Stack entry says Stack has no interface and is never installed alone, which no longer matches the Stack README or this record.

## Integrations directory (added 2026-11-28)

A browsable directory of what connects to the product, one page each, with a count in the hero ("Works with N things"). It answers "will it work with what I have" at a glance and gives the long tail a home that does not crowd the feature pages.

- **Home:** an Integrations index (cards with category filter: Smart home and monitoring, Messaging, Music and media data, Models and styles) and a page per integration. Shipped today: Home Assistant (lights, locks, scenes, schedules). Preview: Uptime Kuma (read-only chat tool, no screen adds an instance yet). Telegram (per-person alerts), MusicBrainz, Cover Art Archive and Wikimedia (song matches, covers, artist photos and bios), Hugging Face and Civitai (more picture and video styles; Civitai is off by default, decided 2026-11-28). Planned: MCP servers. Each page says what it does, what you need, who controls it (an admin switches it on), what it sends out (it links to the Privacy page), and its status. Source: one `integrations.json`, like `features.json`.
- **Stack:** a "Works with" page. Any client built for the OpenAI API (documented in `stack/docs/integrations.md`), MaiPai Home, and the engines and hardware it runs. Name a third-party client only after it is tested.
- Packages from the signed catalog (apps, companions, integrations) join this directory when the catalog ships. Not before.

## Publishing (open)

Where the built static site is hosted, and the manual publish steps, are not written down yet. Until Jesse says where, the sites are built and verified but not published. A publish script (manual, no workflow) is its own job.

## Feature data

One file (`features.json` or similar) holds every feature: area, name, one line, status, whether it needs Stack, and a docs link. The landing tiles, the features index, the feature pages and the README list are generated from it. Status changes in one place.

### Familiar, then further (landing cards)

| From | What Home does | We added |
|---|---|---|
| Spotify DJ | A DJ that talks between songs, off, minimal or full | Song facts, artist bios and lyric translation as it plays, plus your own radio |
| Apple Podcasts | Follow, queue, chapters, offline listening | Snips with notes, transcript search that jumps to the spot, skip rules for every show |
| NotebookLM | Podcasts and briefings made for you | A daily news briefing read by a synth anchor you choose |
| Suno | Songs, bands and albums from a sentence | Stem splitting with karaoke, a full studio mixer, covers and restyles of real songs |
| CapCut | Fast video editing and captions | Editing by asking in chat, cutting to the beat, whole films from one sentence |
| Perplexity | Researched answers with sources | A flag on claims it cannot support, offline Wikipedia and reference books |

### Comparison map (source for the per-feature tables)

| Feature | Instead of |
|---|---|
| Chat with memory | ChatGPT, Claude, Gemini |
| Research with sources | Perplexity, ChatGPT deep research |
| Natural voice with laughs and sighs | ChatGPT voice mode |
| Songs, albums and bands | Suno, Udio |
| Split songs, remix, covers | LALAL.AI, Moises |
| Sound effects | ElevenLabs sound effects |
| Voice clone and voice-over | ElevenLabs |
| Pictures | Midjourney, DALL-E |
| Erase, upscale, remove background, swap clothes with the face kept | Photoshop, Canva, remove.bg |
| Video with film looks and styles | Runway, Sora, Kling |
| Edit video, transitions, captions | CapCut, Descript |
| A film from one sentence | Higgsfield |
| Spoken AI podcasts and briefings | NotebookLM audio overviews |
| An AI DJ | Spotify DJ |
| Companions | Character.ai, Replika |
| Your own music, radio and podcasts | Spotify, Apple Music, Apple Podcasts |
| News with summaries and read-aloud | Apple News |
| Wikipedia and reference books offline | Kiwix |
| Books and audiobooks | Kindle, Audible |
| Pictures, videos and files in one Library | Google Photos, iCloud, Dropbox |
| Transcripts and captions | Otter, Descript |
| Lights, locks, reminders and timers | Alexa, Google Home, Siri |
| Weather | A weather app |
