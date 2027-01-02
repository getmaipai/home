import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const EXTENSIONS = [".ts", ".tsx"];
const fileAt = (path: string): string | undefined => EXTENSIONS.map((ext) => `${path}${ext}`).find((file) => existsSync(file));

/** Whether this kit file, or anything it imports by a relative path, imports a `@/kit/*` alias: pre-bundling takes those along. */
function needsAlias(file: string, seen: Set<string>): boolean {
  if (seen.has(file)) return false;
  seen.add(file);
  const source = readFileSync(file, "utf8");
  if (source.includes('"@/kit/')) return true;
  return [...source.matchAll(/from "(\.{1,2}\/[^"]+)"/g)].some((match) => {
    const next = fileAt(resolve(dirname(file), match[1]!));
    return next !== undefined && needsAlias(next, seen);
  });
}

/** The `@maipai/ui/src/<path>` specifiers Home's own source imports whose kit file needs the alias (see `optimizeDeps.exclude`). */
export function kitModulesNeedingTheAlias(kitSrc: string, homeSrc: string): string[] {
  const found = new Set<string>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) { walk(path); continue; }
      if (!/\.tsx?$/.test(entry.name)) continue;
      for (const match of readFileSync(path, "utf8").matchAll(/from "@maipai\/ui\/src\/([^"]+)"/g)) found.add(match[1]!);
    }
  };
  walk(homeSrc);
  return [...found].filter((rest) => {
    const file = fileAt(`${kitSrc}/${rest}`);
    return file !== undefined && needsAlias(file, new Set());
  }).map((rest) => `@maipai/ui/src/${rest}`).sort();
}
