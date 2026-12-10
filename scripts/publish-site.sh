#!/usr/bin/env bash
# Manual publish of a static docs/marketing site to GitHub Pages (the gh-pages branch).
#
#   bash scripts/publish-site.sh [--repo home|stack] [--serve [PORT]] [--keep]   dry run (default)
#   bash scripts/publish-site.sh [--repo home|stack] --push                       real publish
#
# Dry run: builds with the Pages base path, fixes raw root links, checks every link and asset,
# compares the result with the live gh-pages branch and prints what would change (counts, pages
# that disappear). Nothing leaves this machine. --push force-pushes a fresh gh-pages branch and
# is for Jesse's word in the moment only. Never run this from a workflow (it refuses).
# Details: docs/dev/publish-site.md
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REPO=home PUSH=0 SERVE="" KEEP=0
while [ $# -gt 0 ]; do
  case "$1" in
    --repo) REPO="${2:?--repo needs home or stack}"; shift ;;
    --push) PUSH=1 ;;
    --serve) SERVE=4173; case "${2:-}" in ''|--*) ;; *) SERVE="$2"; shift ;; esac ;;
    --keep) KEEP=1 ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "publish-site: unknown option $1" >&2; exit 2 ;;
  esac
  shift
done

if [ -n "${GITHUB_ACTIONS:-}" ] || [ -n "${CI:-}" ]; then
  echo "publish-site: refusing to run in CI. Publishing is manual, from a Mac, on Jesse's word." >&2; exit 2
fi

# Per-site config. BASE is the path on github.io; DIR the site source; REMOTE the Pages repo.
case "$REPO" in
  home)
    DIR="$ROOT/docs/site-fumadocs"; BASE=/home; REMOTE=getmaipai/home
    PAGES_URL=https://getmaipai.github.io/home/ ;;
  stack)
    # Built from a clean export of the Stack repo's origin/main (docs/site), so local edits
    # in the Stack checkout never leak into a publish. STACK_REPO overrides the checkout path.
    STACK_REPO="${STACK_REPO:-$ROOT/../../../stack}"
    [ -d "$STACK_REPO/.git" ] || STACK_REPO=/Users/jessetorres/Developer/github.com/getmaipai/stack
    [ -d "$STACK_REPO/.git" ] || { echo "publish-site: no Stack checkout found; set STACK_REPO=<path>." >&2; exit 3; }
    BASE=/stack; REMOTE=getmaipai/stack; PAGES_URL=https://getmaipai.github.io/stack/
    DIR="" ;;
  *) echo "publish-site: --repo must be home or stack" >&2; exit 2 ;;
esac

WORK="$(mktemp -d "${TMPDIR:-/tmp}/publish-site.XXXXXX")"
OUT="$WORK/out" LIVE="$WORK/live"
SERVER_PID=""
cleanup() {
  [ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null || true
  [ "$KEEP" = 1 ] || rm -rf "$WORK"
}
trap cleanup EXIT

if [ "$REPO" = stack ]; then
  git -C "$STACK_REPO" fetch -q origin main
  mkdir -p "$WORK/src" && git -C "$STACK_REPO" archive origin/main docs | tar -x -C "$WORK/src"
  DIR="$WORK/src/docs/site"
  echo "stack source: origin/main $(git -C "$STACK_REPO" rev-parse --short origin/main)"
fi
SITE_DIRTY_BEFORE="$([ "$REPO" = home ] && git -C "$ROOT" status --porcelain -- "$DIR" | head -1 || true)"
echo "== build ($REPO, base path $BASE)"
cd "$DIR"
bun install --frozen-lockfile >/dev/null 2>&1 || bun install >/dev/null
DOCS_BASE_PATH="$BASE" bun run build >"$WORK/build.log" 2>&1 || { tail -30 "$WORK/build.log"; echo "publish-site: build failed (log above)." >&2; exit 1; }
mkdir -p "$OUT" && cp -R out/. "$OUT/"
rm -rf out .next
# The build's screenshot sync can touch tracked files; leave the checkout as it was.
# Only when the site folder was clean before the build: an uncommitted edit must never be wiped (2026-12-10).
[ "$REPO" = home ] && [ -z "$SITE_DIRTY_BEFORE" ] && git -C "$ROOT" checkout -- "$DIR" 2>/dev/null || true

# Raw HTML in pages (images, card links) uses root paths that Next does not prefix.
# Add the base path to them; paths already under it are left alone.
find "$OUT" -type f \( -name '*.html' -o -name '*.txt' -o -name '*.md' \) -print0 |
  xargs -0 perl -pi -e 's{((?:src|href)=\\?["\x27])/(?!'"${BASE#/}"'[/"\x27\\?#]|/)}{$1'"$BASE"'/}g'
# The same assets also appear inside the page data (JSON strings, preload hints) that React reads
# when the page loads; unfixed, images vanish after hydration. Static asset folders only: Next
# prefixes its own links.
find "$OUT" -type f \( -name '*.html' -o -name '*.txt' \) -print0 |
  xargs -0 perl -pi -e 's{(\\?")/(?!'"${BASE#/}"'/)(img|screens|brand)/}{$1'"$BASE"'/$2/}g'
touch "$OUT/.nojekyll"

echo "== link check"
bad=0
resolve() { # url path under BASE -> exists in OUT?
  local p="${1#"$BASE"}"; p="${p#/}"; p="${p%%[?#]*}"
  [ -z "$p" ] && return 0
  [ -e "$OUT/$p" ] || [ -e "$OUT/$p.html" ] || [ -e "$OUT/${p%/}/index.html" ]
}
while IFS= read -r ref; do
  case "$ref" in "$BASE"/*|"$BASE") resolve "$ref" || { echo "dead link: $ref"; bad=1; } ;;
    *) echo "outside base path: $ref"; bad=1 ;; esac
done < <(grep -rhoE --include='*.html' '(src|href)="/[^"]+' "$OUT" | sed -E 's/^(src|href)="//' | grep -vE '^//' | sort -u)
# Fonts and images named inside CSS.
while IFS= read -r ref; do
  case "$ref" in data:*|http*|"") continue ;; esac
  case "$ref" in /*) resolve "$ref" || { echo "dead css asset: $ref"; bad=1; } ;; esac
done < <(grep -rhoE --include='*.css' 'url\(["'"'"']?[^)"'"'"']+' "$OUT" | sed -E "s/^url\(['\"]?//" | sort -u)
[ "$bad" = 0 ] || { echo "publish-site: fix the links above, then run again." >&2; exit 1; }
if grep -rlE --include='*.html' --include='*.txt' '\\?"/(img|screens|brand)/' "$OUT" | head -3 | grep .; then
  echo "publish-site: unprefixed asset paths remain in the files above." >&2; exit 1
fi
echo "ok: all root links and assets resolve under $BASE"

echo "== compare with live gh-pages ($REMOTE)"
URL="$(git -C "$ROOT" remote get-url origin | sed -E "s#/[^/]+(\.git)?\$#/${REMOTE#*/}.git#")"
if git clone -q --depth 1 -b gh-pages "$URL" "$LIVE" 2>/dev/null; then
  rm -rf "$LIVE/.git"
  (cd "$LIVE" && find . -type f | sort) >"$WORK/live.txt"
  (cd "$OUT" && find . -type f | sort) >"$WORK/new.txt"
  comm -13 "$WORK/live.txt" "$WORK/new.txt" >"$WORK/added.txt"
  comm -23 "$WORK/live.txt" "$WORK/new.txt" >"$WORK/removed.txt"
  comm -12 "$WORK/live.txt" "$WORK/new.txt" | while IFS= read -r f; do cmp -s "$LIVE/$f" "$OUT/$f" || echo "$f"; done >"$WORK/changed.txt"
  echo "live: $(wc -l <"$WORK/live.txt" | tr -d ' ') files, new: $(wc -l <"$WORK/new.txt" | tr -d ' ') files"
  echo "added $(wc -l <"$WORK/added.txt" | tr -d ' '), removed $(wc -l <"$WORK/removed.txt" | tr -d ' '), changed $(wc -l <"$WORK/changed.txt" | tr -d ' ')"
  echo "-- pages that would disappear (old URLs that start returning 404):"
  grep -E '\.html$' "$WORK/removed.txt" | sed -E "s#^\./#$PAGES_URL#; s#\.html\$##" | grep -v '404$' | head -40 || true
  [ "$(grep -cE '\.html$' "$WORK/removed.txt" || true)" = 0 ] && echo "(none)"
  echo "-- new pages (first 15):"
  grep -E '\.html$' "$WORK/added.txt" | sed -E "s#^\./#$PAGES_URL#; s#\.html\$##" | head -15 || true
  echo "-- other removed files: $(grep -vcE '\.html$|^\./_next/|^\./llms\.mdx/' "$WORK/removed.txt" || true) (build assets under _next/ and llms.mdx/ excluded)"
  grep -vE '\.html$|^\./_next/|^\./llms\.mdx/' "$WORK/removed.txt" | head -15 || true
else
  echo "no gh-pages branch yet on $REMOTE: everything is new ($(find "$OUT" -type f | wc -l | tr -d ' ') files)"
fi

if [ -n "$SERVE" ]; then
  mkdir -p "$WORK/serve" && ln -s "$OUT" "$WORK/serve/${BASE#/}"
  echo "== serving at http://localhost:$SERVE$BASE/  (Ctrl-C to stop)"
  KEEP=1; (cd "$DIR" && bunx --bun serve "$WORK/serve" -l "$SERVE") & SERVER_PID=$!; wait "$SERVER_PID" || true
  exit 0
fi

if [ "$PUSH" != 1 ]; then
  echo "== dry run only. Nothing was pushed. To look at it: add --serve. To publish (Jesse's word first):"
  echo "   bash scripts/publish-site.sh --repo $REPO --push"
  exit 0
fi

echo "== PUSH to gh-pages on $REMOTE"
cd "$OUT"
git init -q -b gh-pages
# The temp repo has no identity of its own: use the source repo's (the GitHub noreply address).
git config user.name "$(git -C "$ROOT" config user.name)"
git config user.email "$(git -C "$ROOT" config user.email)"
git add --all
git commit -q -m "Publish $REPO site (built from $(git -C "${STACK_REPO:-$ROOT}" rev-parse --short "$([ "$REPO" = stack ] && echo origin/main || echo HEAD)"))"
git remote add origin "$URL"
git push -f origin gh-pages
# First publish of a repo: turn Pages on for gh-pages (Stack has no Pages site yet).
gh api "repos/$REMOTE/pages" >/dev/null 2>&1 || gh api -X POST "repos/$REMOTE/pages" -f 'source[branch]=gh-pages' -f 'source[path]=/' >/dev/null
gh api -X POST "repos/$REMOTE/pages/builds" >/dev/null 2>&1 || true
echo "Published. Live in about a minute: $PAGES_URL"
