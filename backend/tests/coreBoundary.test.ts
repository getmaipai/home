// The hub core (accounts, sessions, passkeys, device tokens, people and roles, settings, database) stays
// small enough for a second team to read and extend. This walks every static import reachable from the
// auth middleware and fails when the set grows past the recorded ceiling. docs/dev/core-boundary.md
import { expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

/** Lower this as imports are cut. It never goes up without a reason written in docs/dev/core-boundary.md. */
const CEILING = 98;

const BACKEND = resolve(import.meta.dir, "..");
const ENTRY = join(BACKEND, "src/middleware/auth.ts");
const KIT = resolve(BACKEND, "../frontend/node_modules/@maipai/ui/src");
const scanners = { ts: new Bun.Transpiler({ loader: "ts" }), tsx: new Bun.Transpiler({ loader: "tsx" }) };

/** A local specifier as a file path; null for a package import (the boundary is about this repo's files). */
function resolveLocal(from: string, specifier: string): string | null {
  let base: string;
  if (specifier.startsWith("@/kit/")) base = join(KIT, specifier.slice("@/kit/".length));
  else if (specifier.startsWith("@/")) base = join(BACKEND, "src", specifier.slice(2));
  else if (specifier.startsWith(".")) base = resolve(dirname(from), specifier);
  else return null;
  const candidates = [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), base.replace(/\.js$/, ".ts")];
  const found = candidates.find((path) => existsSync(path) && statSync(path).isFile());
  if (!found) throw new Error(`cannot resolve ${specifier} from ${relative(BACKEND, from)}`);
  return found;
}

/** Every file reachable by static import (type-only imports are erased, dynamic imports are the allowed edge). */
function reachable(entry: string): Map<string, string | null> {
  const parent = new Map<string, string | null>([[entry, null]]);
  for (const file of parent.keys()) {
    if (!/\.tsx?$/.test(file)) continue;
    for (const found of scanners[file.endsWith(".tsx") ? "tsx" : "ts"].scanImports(readFileSync(file, "utf8"))) {
      if (found.kind !== "import-statement") continue;
      const next = resolveLocal(file, found.path);
      if (next && !parent.has(next)) parent.set(next, file);
    }
  }
  return parent;
}

/** `a <- b <- c`: why a file is in the core, so the failure says which import to cut. */
function chain(parent: Map<string, string | null>, file: string): string {
  const steps: string[] = [];
  for (let at: string | null = file; at; at = parent.get(at) ?? null) steps.push(relative(BACKEND, at));
  return steps.join(" <- ");
}

test("the core stays under its recorded file ceiling", () => {
  const files = reachable(ENTRY);
  if (files.size > CEILING) {
    const why = [...files.keys()].map((file) => chain(files, file)).join("\n");
    console.log(why);
  }
  expect(files.size).toBeLessThanOrEqual(CEILING);
});

test("the core does not reach a feature area", () => {
  const files = reachable(ENTRY);
  const feature = /^src\/(lib\/(turn|turnMachine|music|videos|films|voice|tts|companions|imaging|search|assistant|memory)\b|lib\/(apps|packageHost|memory|notifications|llm)\.ts$|routes\/)/;
  const found = [...files.keys()].filter((file) => feature.test(relative(BACKEND, file))).map((file) => chain(files, file));
  expect(found).toEqual([]);
});
