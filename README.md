<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/getmaipai/.github/main/brand/maipai-home-logo-dark.png">
    <img src="https://raw.githubusercontent.com/getmaipai/.github/main/brand/maipai-home-logo-light.png" alt="MaiPai Home" width="320">
  </picture>
</p>

<h3 align="center">Your own AI, at home. For just you or everyone.</h3>

<p align="center">Chat, voice, pictures, video, music and podcasts in one private place on your own computer. Nothing leaves it.</p>

<p align="center">
  <a href="https://getmaipai.github.io/home/"><b>Website</b></a> ·
  <a href="https://getmaipai.github.io/home/features">Features</a> ·
  <a href="https://getmaipai.github.io/home/docs">Docs</a> ·
  <a href="#install">Install</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/site-fumadocs/public/screens/banner-dark.png">
    <img src="docs/site-fumadocs/public/screens/banner-light.png" alt="A list of the optional parts of Home, such as chat, voice, pictures, video and music, each with an on and off switch." width="420">
  </picture>
</p>

- **Start with chat.** Turn on voice, pictures, video, music and more only when you want them.
- **Private.** No subscriptions, no ads, no tracking.
- **For a household.** Child, teen, adult and guest profiles.

See [every feature](https://getmaipai.github.io/home/features), and how each one compares with the apps you use today.

## Install

On the Mac that will run Home, open Terminal and run:

```bash
curl -fsSL https://raw.githubusercontent.com/getmaipai/home/main/scripts/install.sh | sudo bash
```

Home is up in about a minute. Open the address it prints and the setup wizard does the rest. Needs a Mac with 16 GB of memory or more. Early release (0.2.x): read the [changelog](CHANGELOG.md) before you upgrade.

Home runs on [MaiPai Stack](https://getmaipai.github.io/stack/), which manages the AI engines for you.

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
