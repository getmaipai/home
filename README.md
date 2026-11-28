<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/getmaipai/.github/main/brand/maipai-home-logo-dark.png">
    <img src="https://raw.githubusercontent.com/getmaipai/.github/main/brand/maipai-home-logo-light.png" alt="MaiPai Home" width="360">
  </picture>
</p>

<h1 align="center">Your own AI, at home.<br>For just you or everyone.</h1>

<p align="center">Chat, voice, pictures, video, music, podcasts and a robot friend, in one private place on your own computer.<br>Nothing leaves it. Every part is optional.</p>

<p align="center">
  <a href="https://getmaipai.github.io/home/"><b>Website</b></a> ·
  <a href="https://getmaipai.github.io/home/docs/features">Features</a> ·
  <a href="https://getmaipai.github.io/home/docs">Docs</a> ·
  <a href="#install">Install</a> ·
  <a href="CHANGELOG.md">Releases</a> ·
  <a href="https://getmaipai.github.io/stack/">MaiPai Stack</a>
</p>

<p align="center">
  <img alt="License AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-0a8fc9?style=flat-square">
  <img alt="Runs on macOS with Apple silicon" src="https://img.shields.io/badge/runs%20on-macOS%20(Apple%20silicon)-0a8fc9?style=flat-square">
  <img alt="Status: early release" src="https://img.shields.io/badge/status-early%20release-orange?style=flat-square">
</p>

<table>
<tr>
<td valign="top" width="52%">

### Start with chat. Add the rest when you want it.

Use Home just for you, then add profiles, ratings and child safety when others join. No juggling apps, logins or subscriptions.

- **Zero subscriptions, zero ads, zero tracking.**
- **Private by design.** Your chats, memories, pictures and files stay on your computer.
- **One house, many people.** Child, teen, adult and guest profiles.
- **Built on [MaiPai Stack](https://getmaipai.github.io/stack/)**, which runs the AI engines for you.

<a href="#install"><b>Install in one command</b></a>

</td>
<td valign="top" width="48%">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/site-fumadocs/public/screens/banner-dark.png">
    <img src="docs/site-fumadocs/public/screens/banner-light.png" alt="A list of the optional parts of Home, such as chat, voice, pictures, video and music, each with an on and off switch." width="100%">
  </picture>
</td>
</tr>
</table>

## What you can do

<table>
<tr>
<td valign="top" width="33%"><b>Chat</b><br>With memory. Ask once and it makes pictures, songs and documents, sets reminders and runs your lights, with an Undo button.</td>
<td valign="top" width="33%"><b>Voice</b><br>Talk and listen, with laughs and sighs, your own cloned voice and a voice-over for any script.</td>
<td valign="top" width="33%"><b>Pictures</b><br>Make them, edit them in chat, and swap clothes or backgrounds while keeping the faces.</td>
</tr>
<tr>
<td valign="top"><b>Video and films</b><br>Make clips, edit by asking, and turn one sentence into a whole film with characters that stay the same.</td>
<td valign="top"><b>Music</b><br>Songs, bands and albums, stem splitting with karaoke, a studio mixer and a DJ that talks between songs.</td>
<td valign="top"><b>Podcasts</b><br>Follow shows, save them offline, snip clips with notes and search transcripts.</td>
</tr>
<tr>
<td valign="top"><b>News and search</b><br>Summaries written on your own computer, researched answers with sources, and Wikipedia offline.</td>
<td valign="top"><b>Memory</b><br>See it, fix it and forget it, with sharing levels for a household.</td>
<td valign="top"><b>Family and safety</b><br>Child, teen, adult and guest profiles, passcodes and a locked tile for adult media.</td>
</tr>
<tr>
<td valign="top"><b>Companions and a robot</b><br>Give a companion a voice and a look, and put it in a StackChan robot.</td>
<td valign="top"><b>Apps for the house</b><br>Weather, books, radio, smart-home controls, backups and updates with a way back.</td>
<td valign="top"><b>Your choice of parts</b><br>Each area has its own page. <i>Preview</i> means rough edges. <i>Planned</i> means not built yet.</td>
</tr>
</table>

Home covers what people like in apps such as Spotify, Apple Podcasts, NotebookLM, Suno, CapCut and Perplexity, then goes further. Every [feature page](https://getmaipai.github.io/home/docs/features) has a table that compares it with those apps, rated only from their makers' own documentation.

## Private by design

What you create, say and remember stays on your own computer. No company holds your data, so there is nothing to sell, leak or aim ads with, and nothing trains anyone's AI. Home does reach out for information it needs: web searches, weather, news and podcast feeds, model downloads, updates and a daily check for a new release. The Privacy page in Settings lists each request and what it sends. There is no tracking and no crash reporting.

## Install

On the Mac that will run Home, open Terminal and run:

```bash
curl -fsSL https://raw.githubusercontent.com/getmaipai/home/main/scripts/install.sh | sudo bash
```

Home is up in about a minute. Open the address it prints and the setup wizard installs the AI engine. Steps, upgrade, rollback and uninstall: [Install, upgrade, uninstall and fix](docs/user/install-upgrade-uninstall.md).

**What you need.** A Mac. Chat and basic voice run on 16 GB of memory or more. Reading pictures needs 32 GB, songs need 64 GB, and making video needs 128 GB.

**Status.** Home is an early release (0.2.x), first tested on a Mac Studio, with rough edges in places. Read the [changelog](CHANGELOG.md) before you upgrade. Found a bug? Open an issue on this repo.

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
