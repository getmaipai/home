<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/getmaipai/.github/main/brand/maipai-home-logo-dark.png">
    <img src="https://raw.githubusercontent.com/getmaipai/.github/main/brand/maipai-home-logo-light.png" alt="MaiPai Home" width="360">
  </picture>
</p>

<h3 align="center">Your own AI, at home. For just you or everyone.</h3>

<p align="center"><a href="#install">Quick start</a> · <a href="docs/site-fumadocs/content/docs/user/index.mdx">Documentation</a> · <a href="CHANGELOG.md">Releases</a> · <a href="https://github.com/getmaipai/stack">MaiPai Stack</a></p>

Chat, voice, pictures, video, music, podcasts and a robot friend, all in one private place on your own computer. Nothing leaves it. Use it just for you, then add profiles, ratings and child safety when others join.

Every part is optional. Start with chat alone, and turn on voice, pictures, video, music or the rest when you want them. No juggling apps, logins or subscriptions.

<picture>
  <img src="docs/site-fumadocs/public/screens/home-desktop-light.png" alt="The Home screen: a greeting, the people in the house, update status and recent activity." width="720">
</picture>

## What you can do

- **Chat** with memory. Ask once and it makes pictures, songs, videos and documents, sets reminders and controls your lights, with an **Undo** button for house actions.
- **Voice.** Talk and listen, with laughs and sighs, your own cloned voice and a voice-over for any script.
- **Pictures.** Make them, edit them in chat or an editor, and swap clothes or backgrounds while keeping the faces.
- **Video and films.** Make clips, edit them by asking, and turn one sentence into a whole film with characters that stay the same.
- **Music.** Songs, bands and albums, stem splitting with karaoke, a studio mixer, sound effects and a DJ that talks between songs.
- **Podcasts.** Follow shows, save them offline, snip clips with notes, search transcripts and set skip rules per show.
- **News, search and reference.** Summaries written on your own computer, researched answers with sources, and Wikipedia offline.
- **Memory** you can see, fix and forget, with sharing levels for a household.
- **Family and safety.** Child, teen, adult and guest profiles, passcodes and a locked tile for adult media.
- **Companions and a robot.** Give a companion a voice and a look, and put it in a StackChan robot.
- **Apps for the house.** Weather, books, radio, smart-home controls, backups and updates with a way back.

Each area has its own page with the full list of what it does. *Preview* means it works with rough edges. *Planned* means it is not built yet.

## Familiar, then further

Home brings together what people like in today's popular apps, then goes past it.

- **A DJ like Spotify's**, plus song facts, artist bios and lyric translation as it plays.
- **Podcasts like Apple Podcasts**, plus snips with notes and transcript search that jumps to the spot.
- **Briefings like NotebookLM**, read by a synth anchor you choose.
- **Songs like Suno**, plus stem splitting, a studio mixer and covers of real songs.
- **Video editing like CapCut**, by asking in chat, with cuts to the beat and whole films from one sentence.
- **Answers like Perplexity**, with a flag on claims it cannot support.

Each feature page lists the apps it replaces. Home is free, runs on your own computer and shows no ads. A podcast can still carry its own ads. Ad skip is *Planned*.

## Built on MaiPai Stack

Home runs on [MaiPai Stack](https://github.com/getmaipai/stack), the foundation that installs, tunes and watches the AI engines, queues heavy jobs and keeps everything inside your computer's memory. It is what lets Home work for two people or twenty. Home's installer sets it up for you.

## Private by design

What you create, say and remember stays on your own computer. Your conversations, memories, pictures, songs, videos and files are not sent to a cloud service. No company holds your data, so there is nothing for anyone to sell, leak or use to aim ads at you, and nothing trains anyone's AI.

Home does reach out for information it needs from the world: web searches, weather, news and podcast feeds, downloads of models and updates, and a daily check for a new release. These requests bring information in. The Privacy page in Settings lists each one and what it sends. There is no tracking and no crash reporting.

## Install

On the Mac that will run Home, open Terminal and run:

```bash
curl -fsSL https://raw.githubusercontent.com/getmaipai/home/main/scripts/install.sh | sudo bash
```

Home is up in about a minute. Open the address it prints and the setup wizard installs the AI engine. Steps, upgrade, rollback and uninstall: [Install, upgrade, uninstall and fix](docs/user/install-upgrade-uninstall.md).

**What you need.** A Mac. Chat and basic voice run on 16 GB of memory or more. Reading pictures needs 32 GB, songs need 64 GB, and making video needs 128 GB. Each feature's guide page lists what it needs.

## Status

Home is an early release (0.2.x), first tested on a Mac Studio, with rough edges in places. Read the [changelog](CHANGELOG.md) before you upgrade. Found a bug? Open an issue on this repo.

## Documentation

| Guide | For |
|---|---|
| [User guide](docs/site-fumadocs/content/docs/user/index.mdx) | Everyone in the house. Short pages, one task each. |
| [Admin guide](docs/site-fumadocs/content/docs/admin/index.mdx) | The person who runs the house: setup, settings, backups, support. |
| [Developer guide](docs/site-fumadocs/content/docs/developers/index.mdx) | Contributors: architecture, building, reference. |

## Development

Contributing starts in the Developer guide. `scripts/check.sh` is the gate; it needs a sibling checkout of `getmaipai/.github`. The design record for this README and the public pages is [docs/design/readme-and-landing-pages-2026-11-28.md](docs/design/readme-and-landing-pages-2026-11-28.md).

---

MaiPai is open-source software for personal, self-hosted, non-commercial
use by you and your household. It is not affiliated with, endorsed by, or
sponsored by any platform it can connect to or any product named above.
All product names and trademarks belong to their respective owners. You
are responsible for complying with the terms and laws that apply to you
and the services you access.

The AI in this product runs on third-party models you choose to
download. What they say can be wrong, offensive, or harmful; it is not
medical, legal, or professional advice; and you are responsible for
how you use it. Parents decide what children in the household can
reach.

Licensed under [AGPL-3.0](LICENSE).
