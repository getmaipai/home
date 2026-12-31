#!/usr/bin/env bash
# Intent: change a pinned dependency (commons tag, stack sha, bot version) and land the pin.
set -euo pipefail

die() { echo "pin.sh: $1" >&2; exit "${2:-1}"; }
usage() { die "usage: bash scripts/pin.sh commons <core|spec|ui>-vX.Y.Z | stack <sha> | bot <version> [--no-land] [--dry-run]"; }
kind="${1:-}"; value="${2:-}"
[[ -n "$kind" && -n "$value" ]] || usage
shift 2
no_land=0; dry_run=0
for arg in "$@"; do case "$arg" in --no-land) no_land=1 ;; --dry-run) dry_run=1 ;; *) usage ;; esac; done
root="$(git rev-parse --show-toplevel 2>/dev/null)" || die "run this inside the Home worktree."
cd "$root"
branch="$(git branch --show-current)"
[[ "$branch" == wt/* ]] || die "branch '$branch' is not wt/*; switch to a wt/* worktree and run pin.sh again."
[[ -z "$(git status --porcelain --untracked-files=no)" ]] || die "tracked changes are uncommitted; commit or discard them, then run pin.sh again."
sha_cmd="${MAIPAI_PIN_SHA256_CMD:-set -o pipefail; curl -fsSL \$1 | shasum -a 256 | cut -d' ' -f1}"
ensure_cmd="${MAIPAI_PIN_ENSURE_TAG_CMD:-bash ../commons/scripts/ensure-tag.sh \"\$@\"}"
install_cmd="${MAIPAI_PIN_INSTALL_CMD:-bun install --force}"
stack_dir="${MAIPAI_PIN_STACK_DIR:-../stack}"
gh_cmd="${MAIPAI_PIN_GH_CMD:-gh}"
land_cmd="${MAIPAI_PIN_LAND_CMD:-bash scripts/land.sh}"
run_cmd() { local command="$1"; shift; bash -o pipefail -c "$command" -- "$@"; }
print_cmd() { printf '  %s\n' "$*"; }
changed=()
add_changed() { local item="$1" current; for current in "${changed[@]:-}"; do [[ "$current" == "$item" ]] && return; done; changed+=("$item"); }
# Adds "<tag>) printf ...digest" to commons_archive_sha256 in one script unless it is already there.
add_commons_digest() {
  local file="$1" tag="$2" digest="$3"
  rg -Fq "${tag})" "$file" && return 0
  PIN_FILE="$file" PIN_TAG="$tag" PIN_DIGEST="$digest" python3 - <<'PY'
import os, re
path, tag, digest = os.environ["PIN_FILE"], os.environ["PIN_TAG"], os.environ["PIN_DIGEST"]
text = open(path).read()
pattern = re.compile(r'(commons_archive_sha256\(\) \{.*?)(?m:^(\s*)\*\))', re.S)
updated, count = pattern.subn(lambda m: f'{m.group(1)}{m.group(2)}{tag}) printf \'%s\\n\' "{digest}" ;;\n{m.group(2)}*)', text, count=1)
if count != 1: raise SystemExit(f"could not add {tag} digest to {path}")
open(path, "w").write(updated)
PY
}
# The Commons tags a Stack commit names (backend/ and admin-ui/ package.json, file:../../commons-tags/<pkg>-<tag>/<pkg>), one per line.
# The ui tag's own sibling packages (its file:../spec) come out of the ui tag's archive at install time, so they need no digest of their own here.
stack_commons_tags() {
  local sha="$1" manifest
  for manifest in backend/package.json admin-ui/package.json; do
    git -C "$stack_dir" show "$sha:$manifest" 2>/dev/null | sed -n 's#.*"@maipai/\([a-z][a-z0-9-]*\)"[[:space:]]*:[[:space:]]*"file:\.\./\.\./commons-tags/\1-\([^/"]*\)/\1".*#\2#p' || true
  done | sort -u
}
case "$kind" in
  commons)
    [[ "$value" =~ ^(core|spec|ui|code-agent)-v[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "malformed Commons pin '$value'; use <core|spec|ui|code-agent>-vX.Y.Z."
    pkg="${value%-v*}"; tag="$value"; package_files=()
    for file in backend/package.json frontend/package.json; do
      if rg -q '"@maipai/'"$pkg"'"[[:space:]]*:[[:space:]]*"file:' "$file"; then
        rg -q '"@maipai/'"$pkg"'"[[:space:]]*:[[:space:]]*"file:[^"]*/'"$pkg-$tag"'/' "$file" && die "$tag is already pinned in $file; choose a new tag."
        package_files+=("$file")
      fi
    done
    ((${#package_files[@]} > 0)) || die "no package.json pin found for @maipai/$pkg; add the dependency first."
    for file in scripts/install.sh scripts/engine-computer/maipai-engine; do rg -U -q 'commons_archive_sha256\(\) \{[^}]*\n[[:space:]]*\*\)' "$file" || die "could not find commons_archive_sha256 default in $file; inspect it before retrying."; done
    digest_url="https://github.com/getmaipai/commons/archive/refs/tags/${tag}.tar.gz"
    add_changed scripts/install.sh; add_changed scripts/engine-computer/maipai-engine; add_changed scripts/check.sh
    for file in "${package_files[@]}"; do add_changed "$file"; done
    if ((dry_run)); then
      printf 'Would change:\n'; printf '  %s\n' "${changed[@]}"
      print_cmd "$ensure_cmd $pkg $tag"; print_cmd "$sha_cmd $digest_url"
      for file in "${package_files[@]}"; do print_cmd "replace @maipai/$pkg path in $file"; done
      print_cmd "$install_cmd (cwd backend)"; print_cmd "$install_cmd (cwd frontend)"
    else
      tag_dir="$(run_cmd "$ensure_cmd" "$pkg" "$tag" | tail -n 1)" || die "could not ensure $pkg $tag; check the Commons checkout and retry."
      digest="$(run_cmd "$sha_cmd" "$digest_url")" || die "digest command failed for $digest_url; check the command override or network, then retry."
      [[ "$digest" =~ ^[0-9a-fA-F]{64}$ ]] || die "digest command returned an invalid SHA-256 for $digest_url; fix the override and retry."
      [[ "$digest" != e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855 ]] || die "digest is the SHA-256 of an empty file; the download of $digest_url failed; check the URL and the network, then retry."
      # A tag cut before its version was raised stops every full check on main (check.sh compares the two), so it is refused before anything is written.
      tag_version="$(sed -n 's/^[[:space:]]*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$tag_dir/$pkg/package.json" 2>/dev/null | head -n 1)"
      [[ "$tag_version" == "${tag##*-v}" ]] || die "$tag carries $pkg/package.json version '${tag_version:-none}', not ${tag##*-v}. In getmaipai/commons, raise that version on main, cut a new tag that matches it, and pin that one."
      for file in "${package_files[@]}"; do
        PIN_FILE="$file" PIN_PKG="$pkg" PIN_TAG="$tag" python3 - <<'PY'
import os, re
path, pkg, tag = os.environ["PIN_FILE"], os.environ["PIN_PKG"], os.environ["PIN_TAG"]
text = open(path).read()
pattern = re.compile(r'("@maipai/' + re.escape(pkg) + r'"\s*:\s*"file:[^"\n]*/)[^/"\n]+(/' + re.escape(pkg) + r'")')
updated, count = pattern.subn(lambda m: m.group(1) + pkg + "-" + tag + m.group(2), text, count=1)
if count != 1: raise SystemExit(f"could not replace @maipai/{pkg} pin in {path}")
open(path, "w").write(updated)
PY
      done
      for file in scripts/install.sh scripts/engine-computer/maipai-engine; do add_commons_digest "$file" "$tag" "$digest"; done
      var="$(printf '%s' "$pkg" | tr '[:lower:]-' '[:upper:]_')_TAG"
      rg -q "^[[:space:]]*${var}=\"" scripts/check.sh || die "could not find ${var} in scripts/check.sh; inspect it before retrying."
      sed -E "s/^([[:space:]]*${var}=)\"[^\"]*\"/\1\"${tag}\"/" scripts/check.sh > scripts/check.sh.tmp && cat scripts/check.sh.tmp > scripts/check.sh && rm scripts/check.sh.tmp
      for dir in backend frontend; do (cd "$dir" && run_cmd "$install_cmd") || die "install command failed in $dir; fix the install and retry."; done
      # A kit pin that adds files would leave them "unassessed" and turn main red (the adoption test): give each new file its default verdict in the same commit.
      if [[ "$pkg" == "ui" ]] && rg -q '"elements:scan"' package.json 2>/dev/null; then
        bun run elements:scan --autofill-later || die "the elements adoption autofill failed after the ui pin; run 'bun run elements:scan --autofill-later' and retry."
        add_changed frontend/src/dev/elements-plan.json; add_changed frontend/src/dev/elements-adoption.json
      fi
    fi
    message="Pin $tag"
    ;;
  stack)
    [[ "$value" =~ ^[0-9a-fA-F]{7,40}$ ]] || die "malformed Stack SHA '$value'; use 7 to 40 hexadecimal characters."
    [[ -d "$stack_dir/.git" || -f "$stack_dir/.git" ]] || die "Stack directory '$stack_dir' is missing; set MAIPAI_PIN_STACK_DIR to the Stack checkout."
    full_sha="$(git -C "$stack_dir" rev-parse --verify "$value^{commit}" 2>/dev/null)" || die "Stack SHA '$value' is unknown in $stack_dir; fetch or choose a valid commit."
    disk_plan="$(git -C "$stack_dir" show "$full_sha:docs/disk-plan.json" 2>/dev/null)" || die "Stack commit $value has no docs/disk-plan.json; choose a complete Stack commit."
    for file in scripts/install.sh scripts/engine-computer/maipai-engine; do rg -q '^STACK_TAG=' "$file" || die "could not find STACK_TAG in $file; inspect it before retrying."; add_changed "$file"; done
    add_changed shared/diskPlan.json
    # Every Commons tag the Stack names (backend and the admin page) needs a pinned digest here, or the installer would refuse it or leave the page out.
    new_tags=()
    while IFS= read -r ctag; do
      [[ -n "$ctag" ]] || continue
      for file in scripts/install.sh scripts/engine-computer/maipai-engine; do
        rg -Fq "${ctag})" "$file" || { [[ " ${new_tags[*]:-} " == *" $ctag "* ]] || new_tags+=("$ctag"); }
      done
    done < <(stack_commons_tags "$full_sha")
    disk_docs=(docs/user/install-upgrade-uninstall.md docs/site-fumadocs/content/docs/user/start-here/install-upgrade-uninstall.mdx)
    for file in "${disk_docs[@]}"; do [[ -f "$file" ]] && add_changed "$file"; done
    if ((dry_run)); then
      printf 'Would change:\n'; printf '  %s\n' "${changed[@]}"
      print_cmd "replace STACK_TAG with $full_sha in both scripts"; print_cmd "git -C $stack_dir show $full_sha:docs/disk-plan.json > shared/diskPlan.json"
      for ctag in "${new_tags[@]:-}"; do [[ -n "$ctag" ]] && print_cmd "$sha_cmd https://github.com/getmaipai/commons/archive/refs/tags/${ctag}.tar.gz (add its digest to both scripts)"; done
    else
      for file in scripts/install.sh scripts/engine-computer/maipai-engine; do sed -E "s/^STACK_TAG=?\"?[0-9a-fA-F]+\"?$/STACK_TAG=\"$full_sha\"/" "$file" > "$file.tmp" && chmod --reference="$file" "$file.tmp" 2>/dev/null || chmod "$(stat -f %Lp "$file" 2>/dev/null || stat -c %a "$file")" "$file.tmp"; mv "$file.tmp" "$file"; done
      printf '%s\n' "$disk_plan" > shared/diskPlan.json
      for ctag in "${new_tags[@]:-}"; do
        [[ -n "$ctag" ]] || continue
        digest_url="https://github.com/getmaipai/commons/archive/refs/tags/${ctag}.tar.gz"
        digest="$(run_cmd "$sha_cmd" "$digest_url")" || die "digest command failed for $digest_url; check the network, then retry."
        [[ "$digest" =~ ^[0-9a-fA-F]{64}$ ]] || die "digest command returned an invalid SHA-256 for $digest_url; fix the override and retry."
        [[ "$digest" != e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855 ]] || die "digest is the SHA-256 of an empty file; the download of $digest_url failed; check the URL and the network, then retry."
        for file in scripts/install.sh scripts/engine-computer/maipai-engine; do add_commons_digest "$file" "$ctag" "$digest"; done
      done
      # The install guides quote the Recommended plan with everything ticked ("about N GB"); backend/tests/diskPlanTable.test.ts holds them to the table, so a pin that moves the table moves the number.
      bun -e 'const fs = require("fs"); const tiers = JSON.parse(fs.readFileSync("shared/diskPlan.json", "utf8")).tiers; const gb = (v) => typeof v === "number" ? Math.ceil((v + 2 * 1024 ** 3) / 1024 ** 3) : null; const rows = [["Recommended \\| 64 GB of memory", "p64"], ["Recommended \\| 128 GB of memory \\(adds Quick videos\\)", "p128"], ["Moderate \\| 32 GB", "p32"], ["Minimal \\| 16 or 24 GB", "p16"]]; const all = gb(tiers?.p128?.everything?.required_free_bytes); for (const f of process.argv.slice(1)) { if (!fs.existsSync(f)) continue; let text = fs.readFileSync(f, "utf8"); if (all !== null) text = text.replace(/about \d+ GB\./, `about ${all} GB.`); for (const [label, id] of rows) { const n = gb(tiers?.[id]?.default?.required_free_bytes); if (n !== null) text = text.replace(new RegExp(`(\\| ${label} \\| )\\d+( GB \\|)`), `$1${n}$2`); } fs.writeFileSync(f, text); }' "${disk_docs[@]}" || die "could not update the plan totals in the install guides; edit the free-space table and the 'about N GB' line by hand."
    fi
    message="Pin Stack ${full_sha:0:7}"
    ;;
  bot)
    [[ "$value" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "malformed bot version '$value'; use X.Y.Z."
    pin_file=backend/src/lib/botReleasePin.json; add_changed "$pin_file"
    if ((dry_run)); then
      printf 'Would change:\n'; printf '  %s\n' "${changed[@]}"
      print_cmd "$gh_cmd release view v$value -R getmaipai/stackchan --json assets"; print_cmd "resolve assets and update $pin_file"
    else
      release_json="$(run_cmd "$gh_cmd" release view "v$value" -R getmaipai/stackchan --json assets)" || die "release v$value is missing or could not be read; check GitHub access and retry."
      if ! PIN_FILE="$pin_file" PIN_VERSION="$value" PIN_RELEASE="$release_json" python3 - <<'PY'
import json, os, subprocess
path, version = os.environ["PIN_FILE"], os.environ["PIN_VERSION"]
import re
pin = json.load(open(path)); assets = json.loads(os.environ["PIN_RELEASE"]).get("assets", [])
# The firmware set is named after the release (stackchan-firmware-<version>.tar.gz), so its entry moves with the pin; leaving
# it on an older name made Home fetch a file the new release does not have (2026-11-14: wireless update found no firmware).
for entry in pin.get("firmware", {}).values():
    entry["name"] = re.sub(r"\d+\.\d+\.\d+", version, entry["name"], count=1)
for entry in [*pin.get("assets", {}).values(), *pin.get("firmware", {}).values()]:
    asset = next((a for a in assets if a.get("name") == entry.get("name")), None)
    if asset is None: raise SystemExit(f"release asset missing: {entry.get('name')}")
    entry["size"] = asset["size"]
    digest = asset.get("digest") or ""
    if digest.startswith("sha256:"): entry["sha256"] = digest.split(":", 1)[1]
    else:
        url = asset.get("url")
        if not url: raise SystemExit(f"release asset has no digest or URL: {entry.get('name')}")
        command = os.environ.get("MAIPAI_PIN_SHA256_CMD", "set -o pipefail; curl -fsSL $1 | shasum -a 256 | cut -d' ' -f1")
        result = subprocess.run(["bash", "-o", "pipefail", "-c", command, "--", url], text=True, capture_output=True)
        if result.returncode: raise SystemExit(f"digest command failed for {url}: {result.stderr.strip()}")
        digest = result.stdout.strip()
        if len(digest) != 64 or any(c not in "0123456789abcdefABCDEF" for c in digest): raise SystemExit(f"invalid SHA-256 for {entry.get('name')}")
        if digest.lower() == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855": raise SystemExit(f"digest is the SHA-256 of an empty file; the download of {url} failed; check the URL and the network, then retry.")
        entry["sha256"] = digest
# What a unit running this firmware reports about itself (the release's unit-version.json). It only labels the firmware as
# current in Home's Software card, so a release without the file, or a failed read, drops the field instead of keeping an old one.
stackchan = pin.get("firmware", {}).get("stackchan")
if isinstance(stackchan, dict):
    stackchan.pop("unit_version", None)
    note = next((a for a in assets if a.get("name") == "unit-version.json" and a.get("url")), None)
    if note is not None:
        fetch = os.environ.get("MAIPAI_PIN_FETCH_CMD", "curl -fsSL $1")
        got = subprocess.run(["bash", "-c", fetch, "--", note["url"]], text=True, capture_output=True)
        try: unit = json.loads(got.stdout).get("unit_version") if got.returncode == 0 else None
        except ValueError: unit = None
        if isinstance(unit, str) and re.fullmatch(r"[0-9A-Za-z.+-]{1,64}", unit): stackchan["unit_version"] = unit
pin["version"] = version
with open(path, "w") as f: json.dump(pin, f, indent=2); f.write("\n")
PY
      then die "release asset missing or invalid; inspect release v$value and retry."; fi
    fi
    message="Pin bot $value"
    ;;
  *) die "unknown kind '$kind'; use commons, stack or bot." ;;
esac
if ((dry_run)); then
  printf 'Would commit: %s\n' "$message"
  print_cmd "git add -- ${changed[*]}"
  print_cmd "git commit -q -F <message and changed-file list>"
  ((no_land)) || print_cmd "$land_cmd"
  exit 0
fi
changed=()
while IFS= read -r file; do [[ -n "$file" ]] && changed+=("$file"); done < <(git diff --name-only)
((${#changed[@]} > 0)) || die "pin produced no file changes; choose a different pin."
body_file="$(mktemp)"; trap 'rm -f "$body_file"' EXIT
printf '%s\n\nFiles:\n' "$message" > "$body_file"
printf ' - %s\n' "${changed[@]}" >> "$body_file"
git add -- "${changed[@]}"
git commit -q -F "$body_file" || die "commit failed; inspect the staged pin changes and retry."
if ((no_land)); then printf 'Committed %s; landing skipped.\n' "$message"; exit 0; fi
run_cmd "$land_cmd" || die "landing failed; the pin commit remains on this worktree for review."
