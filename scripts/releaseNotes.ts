// OPS-04: turns the commit subjects between two release tags into a short note a household can read.
// Pure functions (tested in scripts/releaseNotes.test.ts) plus a small CLI used by scripts/release-notes.sh:
//   bun scripts/releaseNotes.ts <from-tag> <to-tag> [--subjects-file F] [--out-dir D]
// Writes docs/releases/<to-tag>.md. Nothing here tags, ships or touches the live hub.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

export const MAX_BULLETS = 12;
export type Group = "New" | "Better" | "Fixed";
const ORDER: Group[] = ["New", "Better", "Fixed"];

// Words that never reach a household note: work-tracking talk and anything about how we study other products.
const BANNED = /\b(audits?|comparisons?|competitors?|backlog|lander|gate|worktree|rebase|tsc|lint|ledger|pin(?:s|ned)?\b.*\b(?:ui|commons|stack|bot|spec)|bump)\b/i;
const ID = /\b[A-Z][A-Z0-9]{1,}-\d+[a-z]?\b/g;
const FILE = /(?:[\w.-]+\/)+[\w.-]*|\b[\w-]+\.(?:tsx?|jsx?|sh|md|json|ya?ml|sql|toml|lock|plist)\b/g;

function stripClause(raw: string): string {
  return raw
    .replace(/\((?:verify|lander|for wt)[^)]*\)/gi, "")
    .replace(/\([^)]*\)/g, "")
    .replace(/`[^`]*`/g, "")
    .replace(ID, "")
    .replace(/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/g, "")
    .replace(FILE, "")
    .replace(/\b([a-z]+)_([a-z_]+)\b/g, (m) => m.replace(/_/g, " "))
    .replace(/,?\s+(?:see|in|from)\s*$/i, "")
    .replace(/\s{2,}/g, " ")
    .replace(/^[\s:,;.-]+|[\s:,;.-]+$/g, "")
    .trim();
}

function groupFor(prefixType: string | null, text: string): Group {
  const lower = text.toLowerCase();
  if (prefixType === "fix" || /^(fix|fixed|fixes|stop|stops|no longer|repair|repaired|correct|corrected)\b/.test(lower)) return "Fixed";
  if (prefixType === "feat" || /^(add|adds|added|new|you can|now lets|introduc)/.test(lower)) return "New";
  return "Better";
}

/** One bullet per usable clause of a commit subject; none when the subject is internal work. */
export function bulletsFromSubject(subject: string): Array<{ group: Group; text: string }> {
  let s = subject.trim();
  if (!s || /^(merge|revert|generated:|pin\b|docs?(\(|:)|chore|test(\(|:)|ci(\(|:)|refactor|build(\(|:))/i.test(s)) return [];
  const m = /^([a-z]+)(?:\([^)]*\))?!?:\s*/.exec(s);
  const type = m?.[1] ? m[1].toLowerCase() : null;
  if (m) s = s.slice(m[0].length);
  const out: Array<{ group: Group; text: string }> = [];
  for (const clause of s.replace(/\([^)]*\)/g, (p) => (/;/.test(p) ? "" : p)).split(/;\s+|,\s+(?=[A-Z][A-Z0-9]+-\d+)/)) {
    if (BANNED.test(clause)) continue;
    const cleaned = stripClause(clause);
    if (cleaned.length < 12 || !/[a-z]/i.test(cleaned) || BANNED.test(cleaned)) continue;
    const text = cleaned.charAt(0).toUpperCase() + cleaned.slice(1) + (/[.!?]$/.test(cleaned) ? "" : ".");
    out.push({ group: groupFor(type, cleaned), text });
  }
  return out;
}

/** The markdown note for one release: grouped New, Better, Fixed; at most MAX_BULLETS bullets in all. */
export function buildNote(tag: string, subjects: string[]): string {
  const seen = new Set<string>();
  const byGroup: Record<Group, string[]> = { New: [], Better: [], Fixed: [] };
  let total = 0;
  for (const subject of subjects) {
    for (const b of bulletsFromSubject(subject)) {
      const key = b.text.toLowerCase();
      if (seen.has(key) || total >= MAX_BULLETS) continue;
      seen.add(key);
      byGroup[b.group].push(b.text);
      total++;
    }
  }
  const sections = ORDER.filter((g) => byGroup[g].length > 0).map((g) => `## ${g}\n\n${byGroup[g].map((t) => `- ${t}`).join("\n")}`);
  const body = sections.length > 0 ? sections.join("\n\n") : "Small behind-the-scenes changes only. Nothing to do on your side.";
  return `# ${tag}\n\n${body}\n`;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const take = (flag: string) => { const i = args.indexOf(flag); if (i < 0) return null; const [, v] = args.splice(i, 2); return v ?? null; };
  const subjectsFile = take("--subjects-file");
  const outDir = take("--out-dir") ?? resolve(import.meta.dir, "../docs/releases");
  const [from, to] = args;
  if (!from || !to || !/^v?\d+\.\d+\.\d+$/.test(to)) {
    console.error("Usage: scripts/release-notes.sh <from-tag> <to-tag>  (tags look like v0.2.99)");
    process.exit(2);
  }
  let subjects: string[];
  if (subjectsFile) subjects = readFileSync(subjectsFile, "utf8").split("\n");
  else {
    const r = spawnSync("git", ["log", "--no-merges", "--format=%s", `${from}..${to}`], { encoding: "utf8" });
    if (r.status !== 0) { console.error(`git could not list ${from}..${to}: ${r.stderr.trim()}. Check both tags exist (git fetch --tags).`); process.exit(1); }
    subjects = r.stdout.split("\n");
  }
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, `${to}.md`);
  writeFileSync(file, buildNote(to, subjects));
  console.log(file);
}
