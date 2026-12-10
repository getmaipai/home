# Publishing the static sites (GitHub Pages)

`scripts/publish-site.sh` builds a static site with the Pages base path, checks every link and
asset, and compares the result with the live `gh-pages` branch. It runs by hand on a Mac. It
never runs in a workflow (it exits when `CI` or `GITHUB_ACTIONS` is set), because GitHub limits
how often workflows run.

## Use

```bash
bash scripts/publish-site.sh                # dry run: build, link check, diff against live
bash scripts/publish-site.sh --serve 4173   # same, then serve it at http://localhost:4173/home/
bash scripts/publish-site.sh --push         # real publish; only on the owner's word
```

`--repo home` is the default. `--repo stack` builds a clean export of the Stack repo's
`origin/main` (`docs/site`, base path `/stack`), so local edits in the Stack checkout never leak
in; `STACK_REPO` overrides the checkout path. Stack has no `gh-pages` yet, so its first `--push`
also turns Pages on for that branch. Use `--keep` to leave the temp build in `$TMPDIR` for inspection.

## What it does

1. Builds `docs/site-fumadocs` with `DOCS_BASE_PATH=/home` (Next `basePath`).
2. Prefixes the base path on root links that Next does not touch: raw `<img>` and `<a>` in MDX
   (`/img`, `/screens`, `/brand`, `/docs`, ...) and the same asset paths inside the page data
   (JSON strings and preload hints). Missing the page data makes images vanish after load.
3. Fails on any root link or CSS asset that does not resolve inside the output, or any asset
   path left without the base.
4. Clones `gh-pages` and prints file counts (added, removed, changed) and the pages whose URLs
   would start returning 404.
5. `--push` creates a fresh single-commit `gh-pages` (force push, no history) and asks Pages to
   rebuild.

## Where the sites live

| Site | Source | Address |
|---|---|---|
| Home | `docs/site-fumadocs` | https://getmaipai.github.io/home/ (this repo, `gh-pages`) |
| Org page | repo `getmaipai/getmaipai.github.io` | https://getmaipai.github.io/ (separate Astro site, not touched here) |
| Stack | Stack repo, `docs/site` | https://getmaipai.github.io/stack/ (not published yet) |

The script replaces the earlier `publish-docs.sh` (removed in AUDIT-GATE-01 because nothing
referenced it; the last publish was 2026-10-16).

## Shared kit and the docs gate (2026-12-10)

The Home site uses the shared `@maipai/docs-kit` (tag `docs-kit-docs-kit-v0.2.3` in `commons-tags`, a `file:` dependency in `docs/site-fumadocs/package.json`). `scripts/sync-kit.ts` copies it into `.kit/` at build time; never edit `.kit/`. A git worktree needs a symlink so the relative path resolves: `ln -s <getmaipai>/commons-tags <home>/.claude/worktrees/commons-tags`. The build runs `check-no-stars.ts` and fails on a star count or button. The nav is fixed by the kit (Features, Docs, Sponsor, View on GitHub); extra links go in `footerLinks` in `src/lib/site.ts`.

Only pages under `docs/site-fumadocs/content/docs/` with `type:` and `audience:` front matter are gated (`scripts/check.sh` runs the org docs gate, `std-v0.4.2`). `docs/.docs-gate-baseline.json` lists the 14 pages that still break a rule (length and the word "user" in screen labels); fix a page, then remove its entry.
