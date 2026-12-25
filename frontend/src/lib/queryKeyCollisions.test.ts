// Guard: one query key must never hold two data shapes. React Query keeps one
// cache entry per key, so two calls that share a literal key but return
// different types hand each other the wrong shape (the memory chips list and
// the Memories page both used ["memory-list","me"]; one stored an array, the
// other a page object, and a reopened chat white-screened on `.find`).
//
// Static scan of non-test source under src/: every useQuery, useInfiniteQuery,
// useSuspenseQuery and queryOptions call with an object literal gets its
// queryKey (constants resolved) and a shape signature (the type argument if
// written, else the queryFn text, plus the hook kind). Two calls with the same
// key and different signatures fail unless the key is in ALLOWED_SHARED_KEYS.
// Limit: only exact key text is compared; keys that collide only at run time
// (a variable that happens to equal "me") are not seen.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

const SRC = join(import.meta.dir, "..");
const HOOKS = new Set(["useQuery", "useInfiniteQuery", "useSuspenseQuery", "queryOptions", "infiniteQueryOptions"]);

/** Keys verified safe to share across different-looking calls. Each entry needs
 * a one-line reason. Add one only after reading both call sites. */
export const ALLOWED_SHARED_KEYS: Record<string, string> = {
  '["voiceover-options"]': "same URL and payload; SpeechOptions only adds optional voice fields to VoiceOptions",
  '["ai-stack-resources-summary"]': "same URL and payload; both types read `current`, ActivityBell's is a wider optional view of the same object",
  '["components"]': "same URL and payload; AiJobCardView's ComponentsView is a field subset of ComponentsOverview",
};

export function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...listSourceFiles(path));
    else if (/\.tsx?$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name) && !name.endsWith(".d.ts")) out.push(path);
  }
  return out;
}

const squash = (text: string) => text.replace(/\s+/g, " ").trim();

export interface QueryCall { file: string; line: number; hook: string; key: string; kind: string; generic: string | null; root: string | null }

/** The fetcher's callee without arguments (the key already carries them): `() => api.people()`,
 * `api.people` and `reads.people(id!)` all give `people`. A generic fetch helper keeps its type
 * argument and URL, since those are what decide the stored shape. */
function fetcherName(fn: string): string {
  const body = fn.replace(/^\(\)\s*=>\s*/, "").replace(/^\{\s*return\s+(.*?);?\s*\}$/, "$1");
  const generic = body.match(/^(\w+<[^>]*>)\s*\(\s*("[^"]*"|`[^`]*`)/);
  if (generic) return generic[1] + "(" + generic[2] + ")";
  const callee = body.match(/^[\w.]*?(\w+)\s*(\(|$)/);
  return callee?.[1] ?? body;
}

export function scanQueryCalls(files: { path: string; text: string }[]): QueryCall[] {
  const parsed = files.map((f) => ({ ...f, sf: ts.createSourceFile(f.path, f.text, ts.ScriptTarget.Latest, true, f.path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS) }));
  // Top-level const NAME = [..] / "str": resolved by name; ambiguous names are dropped.
  const consts = new Map<string, string | null>();
  for (const { sf } of parsed) {
    for (const st of sf.statements) {
      if (!ts.isVariableStatement(st)) continue;
      for (const d of st.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || !d.initializer) continue;
        let init = d.initializer;
        if (ts.isAsExpression(init)) init = init.expression;
        if (!ts.isArrayLiteralExpression(init) && !ts.isStringLiteralLike(init)) continue;
        const text = squash(init.getText(sf));
        const prior = consts.get(d.name.text);
        consts.set(d.name.text, prior === undefined || prior === text ? text : null);
      }
    }
  }
  const calls: QueryCall[] = [];
  for (const { path, sf } of parsed) {
    const resolve = (node: ts.Expression): string => {
      if (ts.isAsExpression(node)) return resolve(node.expression);
      if (ts.isIdentifier(node)) return consts.get(node.text) ?? node.text;
      if (ts.isArrayLiteralExpression(node)) {
        return "[" + node.elements.map((e) => (ts.isSpreadElement(e) ? "..." + resolve(e.expression) : resolve(e))).join(", ") + "]";
      }
      return squash(node.getText(sf));
    };
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && HOOKS.has(node.expression.text)) {
        const arg = node.arguments[0];
        if (arg && ts.isObjectLiteralExpression(arg)) {
          const prop = (name: string) => arg.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && p.name.getText(sf) === name);
          const keyProp = prop("queryKey");
          if (keyProp && (ts.isArrayLiteralExpression(keyProp.initializer) || ts.isIdentifier(keyProp.initializer) || ts.isAsExpression(keyProp.initializer))) {
            const key = resolve(keyProp.initializer);
            if (key.startsWith("[")) {
              const generic = node.typeArguments?.[0] ? squash(node.typeArguments[0].getText(sf)) : null;
              const fn = prop("queryFn")?.initializer;
              // The fetcher with its arrow wrapper and call parens removed: `() => api.people()` and `api.people` match.
              const root = fn ? fetcherName(squash(fn.getText(sf))) : null;
              const kind = node.expression.text.includes("nfinite") ? "infinite" : "plain";
              calls.push({ file: relative(SRC, path), line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, hook: node.expression.text, key, kind, generic, root });
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return calls;
}

/** Same cache entry, different stored data: unlike hook kinds (an infinite query stores
 * pages), or both name a type and the types differ, or both name a fetcher and the fetchers differ.
 * A site that names only a type against one that names only a fetcher cannot be compared. */
function conflicts(a: QueryCall, b: QueryCall): boolean {
  if (a.kind !== b.kind) return true;
  if (a.generic && b.generic && a.generic !== b.generic) return true;
  if (a.root && b.root && a.root !== b.root) return true;
  return false;
}

export function findCollisions(calls: QueryCall[]): { key: string; sites: QueryCall[] }[] {
  const byKey = new Map<string, QueryCall[]>();
  for (const c of calls) byKey.set(c.key, [...(byKey.get(c.key) ?? []), c]);
  return [...byKey.entries()]
    .filter(([key, sites]) => !(key in ALLOWED_SHARED_KEYS) && sites.some((a, i) => sites.slice(i + 1).some((b) => conflicts(a, b))))
    .map(([key, sites]) => ({ key, sites }));
}

const describeCollision = (c: { key: string; sites: QueryCall[] }) =>
  `${c.key}\n` + c.sites.map((s) => `  ${s.file}:${s.line} ${s.hook} ${s.kind} type=${s.generic ?? "-"} fetch=${s.root ?? "-"}`).join("\n");

const realFiles = () => listSourceFiles(SRC).map((path) => ({ path, text: readFileSync(path, "utf8") }));

describe("query key collisions", () => {
  test("the scan sees the memory list queries", () => {
    const keys = scanQueryCalls(realFiles()).map((c) => c.key);
    expect(keys).toContain('["memory-list", "me"]');
    expect(keys).toContain('["memory-list", "me", "chips"]');
  });

  test("the scan flags the shared memory-list key that crashed the chat", () => {
    const files = realFiles().map((f) => f.path.endsWith("apps/chat/chatMemoryChips.ts")
      ? { ...f, text: f.text.replace('["memory-list", "me", "chips"] as const', '["memory-list", "me"] as const') }
      : f);
    const found = findCollisions(scanQueryCalls(files));
    expect(found.map((c) => c.key)).toContain('["memory-list", "me"]');
  });

  test("no two queries share a literal key with different return shapes", () => {
    const found = findCollisions(scanQueryCalls(realFiles()));
    expect(found.map(describeCollision)).toEqual([]);
  });

  test("every allowlisted key still exists", () => {
    const keys = new Set(scanQueryCalls(realFiles()).map((c) => c.key));
    expect(Object.keys(ALLOWED_SHARED_KEYS).filter((k) => !keys.has(k))).toEqual([]);
  });
});
