// YT-GUARD-01 (RULES.md V1): a test or script may name a video service (parser fixtures, allow lists) but may not call one.
// A line that both makes a call and names such a host fails the check. Mirrors the Stack's lint of the same name.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { isBlockedHost } from "../backend/tests/liveGuard";

const CALL = /(?<![\w])fetch\s*\(|\bcurl\b|\bwget\b|\byt-dlp\b|Bun\.connect\s*\(|\.goto\s*\(/i;

export function findLiveCalls(file: string, text: string): Array<{ file: string; line: number; text: string }> {
  return text.split(/\r?\n/).flatMap((line, index) => {
    if (!CALL.test(line)) return [];
    const named = [...line.matchAll(/https?:\/\/([^/\s"'`:?#]+)/gi)].some((match) => isBlockedHost(match[1]!));
    return named ? [{ file, line: index + 1, text: line.trim() }] : [];
  });
}

function files(path: string): string[] {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path).filter((name) => name !== "node_modules").flatMap((name) => files(join(path, name))).filter((name) => /\.(?:ts|tsx|js|mjs|sh)$/.test(name));
}

if (import.meta.main) {
  const root = dirname(import.meta.dir);
  const targets = process.argv.length > 2 ? process.argv.slice(2) : ["backend/tests", "frontend/src", "scripts"].map((dir) => join(root, dir));
  const found = targets.flatMap(files).flatMap((file) => findLiveCalls(file, readFileSync(file, "utf8")));
  for (const item of found) console.error(`${item.file}:${item.line}: this line calls a live video service. Use a hand-written fixture: ${item.text}`);
  if (found.length) process.exitCode = 1;
}
