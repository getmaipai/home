// Intent: count Home routes, tables, settings, large files, and import cycles against committed bounds.
import { createRequire } from "node:module";
import type * as TS from "../backend/node_modules/typescript/lib/typescript.js";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, extname, isAbsolute, join, relative, resolve } from "node:path";

const repoRoot = resolve(dirname(new URL(import.meta.url).pathname), "..");
const ts = createRequire(join(repoRoot, "backend/package.json"))("typescript") as typeof TS;
const KEYS = ["routes", "tables", "settings", "large_files_backend", "large_files_frontend", "loop_backend", "loop_frontend"] as const;
type Key = typeof KEYS[number];
type Baseline = { counts: Record<Key, number>; history: { count: string; from: number; to: number; reason: string }[] };
type Opts = { root: string; baseline: string; base?: string; noWrite: boolean; init: boolean };

function parseArgs(args: string[]): Opts {
  const o: Opts = { root: repoRoot, baseline: "", noWrite: false, init: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--root") o.root = resolve(args[++i] ?? "");
    else if (a === "--baseline") o.baseline = resolve(args[++i] ?? "");
    else if (a === "--base") o.base = args[++i];
    else if (a === "--no-write") o.noWrite = true;
    else if (a === "--init") o.init = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  o.root = resolve(o.root);
  if (!o.baseline) o.baseline = join(o.root, "scripts/ratchets-baseline.json");
  return o;
}

function walkSrc(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === "node_modules" || ent.name === "tests") continue;
    const p = join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkSrc(p));
    else if (/\.tsx?$/.test(ent.name) && !/\.test\.tsx?$/.test(ent.name) && !/\.d\.ts$/.test(ent.name)) out.push(p);
  }
  return out;
}

function source(p: string) {
  const text = readFileSync(p, "utf8");
  return ts.createSourceFile(p, text, ts.ScriptTarget.Latest, true, p.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
}
function isStringArg(n: TS.Expression | undefined): boolean { return !!n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)); }
function propName(n: TS.PropertyName | TS.Expression): string | undefined {
  return ts.isIdentifier(n) || ts.isStringLiteral(n) ? n.text : undefined;
}
const HONO = new Set(["Hono", "OpenAPIHono"]);
function countRoutes(files: string[]): number {
  let count = 0;
  const methods = new Set(["get", "post", "put", "patch", "delete", "options", "all", "on"]);
  for (const file of files) {
    const sf = source(file), honoVars = new Set<string>();
    function scan(n: TS.Node): void {
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) {
        let x: TS.Expression = n.initializer;
        while (ts.isCallExpression(x) && ts.isPropertyAccessExpression(x.expression)) x = x.expression.expression;
        // apiRouter() is Home's own OpenAPIHono factory (backend/src/lib/openapi.ts).
        const factory = ts.isCallExpression(x) && ts.isIdentifier(x.expression) && x.expression.text === "apiRouter";
        if (factory || (ts.isNewExpression(x) && ts.isIdentifier(x.expression) && HONO.has(x.expression.text))) honoVars.add(n.name.text);
      }
      ts.forEachChild(n, scan);
    }
    scan(sf);
    function visit(n: TS.Node): void {
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && methods.has(n.expression.name.text)) {
        const valid = isHonoReceiver(n.expression.expression);
        const idx = n.expression.name.text === "on" ? 1 : 0;
        if (valid && isStringArg(n.arguments[idx])) count++;
      }
      // app.openapi(route, handler) registers a route; schema.openapi("Name") only names a schema.
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "openapi" && n.arguments.length > 1) count++;
      ts.forEachChild(n, visit);
    }
    function isHonoParam(id: TS.Identifier): boolean {
      let p: TS.Node | undefined = id.parent;
      while (p && !ts.isFunctionLike(p)) p = p.parent;
      if (!p || !("parameters" in p)) return false;
      const param = (p as TS.SignatureDeclaration).parameters.find((x) => x.name === id);
      return !!param?.type && ts.isTypeReferenceNode(param.type) && ts.isIdentifier(param.type.typeName) && HONO.has(param.type.typeName.text);
    }
    function isHonoReceiver(expr: TS.Expression): boolean {
      if (ts.isIdentifier(expr)) return honoVars.has(expr.text) || isHonoParam(expr);
      if (ts.isNewExpression(expr)) return ts.isIdentifier(expr.expression) && HONO.has(expr.expression.text);
      if (ts.isCallExpression(expr) && ts.isPropertyAccessExpression(expr.expression)) return isHonoReceiver(expr.expression.expression);
      return false;
    }
    visit(sf);
  }
  return count;
}
function countTables(files: string[]): number {
  let n = 0;
  for (const f of files) { const sf = source(f); const visit = (x: TS.Node) => { if (ts.isCallExpression(x) && ts.isIdentifier(x.expression) && x.expression.text === "sqliteTable") n++; ts.forEachChild(x, visit); }; visit(sf); }
  return n;
}
async function countSettings(root: string): Promise<number> {
  const dir = join(root, "backend/src/settings"); const seen = new Set<string>();
  if (!existsSync(dir)) return 0;
  for (const name of readdirSync(dir).filter((x) => /Keys\.ts$/.test(x) && !/\.test\.ts$/.test(x))) {
    const file = join(dir, name);
    try {
      const mod = await import(`${pathToFileUrl(file)}?ratchet=${Date.now()}`);
      for (const value of Object.values(mod)) if (Array.isArray(value)) for (const item of value) {
        if (item && typeof item === "object" && typeof item.key === "string" && typeof item.scope === "string") seen.add(item.key);
      }
    } catch (e) { throw new Error(`${file}: could not import settings keys (${String(e)}). Fix the module or its runtime imports, then rerun ratchets.`); }
  }
  return seen.size;
}
function pathToFileUrl(path: string): string { return new URL(`file://${path}`).href; }
function git(root: string, args: string[], allowFail = false): string {
  try { return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim(); }
  catch (e) { if (allowFail) return ""; throw e; }
}
/** Every file of a workspace copy, without installed or built output. */
function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? (/^(node_modules|dist|build|coverage|data.*|\..+)$/.test(e.name) ? [] : walk(join(dir, e.name))) : e.isFile() ? [join(dir, e.name)] : []);
}
function largeCount(root: string, ws: string): number {
  let files: string[] = [];
  try { files = git(root, ["ls-files", "--", ws]).split("\n").filter(Boolean); }
  catch { /* not a checkout */ }
  if (!files.length) files = walk(join(root, ws)).map((f) => f.slice(root.length + 1)); // an archive copy has no git to ask
  return files.filter((f) => /\.(?:ts|tsx|js|mjs|css|py)$/.test(f) && existsSync(join(root, f)) && readFileSync(join(root, f), "utf8").split("\n").length - (readFileSync(join(root, f), "utf8").endsWith("\n") ? 1 : 0) > 1500).length;
}
function resolveImport(root: string, ws: string, file: string, spec: string): string | undefined {
  if (!spec.startsWith(".") && !spec.startsWith("@/")) return;
  const base = spec.startsWith("@/") ? join(root, ws, "src", spec.slice(2)) : resolve(dirname(file), spec);
  const candidates = [base];
  if (base.endsWith(".js")) candidates.push(base.slice(0, -3) + ".ts", base.slice(0, -3) + ".tsx");
  else candidates.push(base + ".ts", base + ".tsx", join(base, "index.ts"), join(base, "index.tsx"));
  return candidates.find((p) => existsSync(p) && /\.tsx?$/.test(p));
}
function hasValueImport(clause: TS.ImportClause | undefined): boolean {
  if (!clause) return true;
  if (clause.isTypeOnly || clause.name) return !clause.isTypeOnly;
  if (!clause.namedBindings) return false;
  if (ts.isNamespaceImport(clause.namedBindings)) return true;
  return clause.namedBindings.elements.some((specifier) => !specifier.isTypeOnly);
}
function sccSize(root: string, ws: string, files: string[]): number {
  const ids = new Map(files.map((f, i) => [resolve(f), i]));
  const graph = files.map((file) => {
    const edges = new Set<number>(); const sf = source(file);
    for (const st of sf.statements) {
      if (ts.isImportDeclaration(st) && hasValueImport(st.importClause) && ts.isStringLiteral(st.moduleSpecifier)) {
        const target = resolveImport(root, ws, file, st.moduleSpecifier.text); const id = target ? ids.get(resolve(target)) : undefined; if (id !== undefined) edges.add(id);
      } else if (ts.isExportDeclaration(st) && !st.isTypeOnly && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)) {
        const allType = !!st.exportClause && ts.isNamedExports(st.exportClause) && st.exportClause.elements.every((x) => x.isTypeOnly);
        if (!allType) { const target = resolveImport(root, ws, file, st.moduleSpecifier.text); const id = target ? ids.get(resolve(target)) : undefined; if (id !== undefined) edges.add(id); }
      }
    }
    return [...edges];
  });
  const index = new Int32Array(files.length).fill(-1), low = new Int32Array(files.length), on = new Uint8Array(files.length), stack: number[] = [];
  let serial = 0, max = 0;
  type Frame = { v: number; next: number; parent: number };
  for (let start = 0; start < files.length; start++) {
    if (index[start] !== -1) continue;
    const frames: Frame[] = [{ v: start, next: 0, parent: -1 }];
    while (frames.length) {
      const fr = frames[frames.length - 1]!, v = fr.v;
      if (index[v] === -1) { index[v] = low[v] = serial++; stack.push(v); on[v] = 1; }
      if (fr.next < graph[v]!.length) {
        const w = graph[v]![fr.next++]!;
        if (index[w] === -1) frames.push({ v: w, next: 0, parent: v });
        else if (on[w]) low[v] = Math.min(low[v]!, index[w]!);
      } else {
        frames.pop(); if (fr.parent !== -1) low[fr.parent] = Math.min(low[fr.parent]!, low[v]!);
        if (low[v] === index[v]) { let size = 0, w: number; do { w = stack.pop()!; on[w] = 0; size++; } while (w !== v); max = Math.max(max, size); }
      }
    }
  }
  return max <= 1 ? 0 : max;
}
async function measure(root: string): Promise<Record<Key, number>> {
  const back = walkSrc(join(root, "backend/src")), front = walkSrc(join(root, "frontend/src"));
  return { routes: countRoutes(back), tables: countTables(back), settings: await countSettings(root), large_files_backend: largeCount(root, "backend"), large_files_frontend: largeCount(root, "frontend"), loop_backend: sccSize(root, "backend", back), loop_frontend: sccSize(root, "frontend", front) };
}
function readBaseBaseline(root: string, base: string): Partial<Baseline> | undefined {
  const raw = git(root, ["show", `${base}:scripts/ratchets-baseline.json`], true); if (!raw) return;
  try { return JSON.parse(raw) as Baseline; } catch { return; }
}
function getBase(root: string, explicit?: string): string | undefined {
  const named = explicit ?? process.env.LAND_DIFF_BASE;
  let base = named;
  if (!base) {
    // Both mains may exist; the newer merge base keeps other people's commits out of the range.
    for (const ref of ["refs/pipeline/main", "origin/main"]) {
      const found = git(root, ["merge-base", "HEAD", ref], true);
      if (found && (!base || git(root, ["merge-base", base, found], true) === base)) base = found;
    }
  }
  return base;
}
function trailerReasons(root: string, base?: string): Map<string, string> {
  const out = new Map<string, string>(); if (!base) return out;
  const log = git(root, ["log", `${base}..HEAD`, "--format=%B"], true);
  for (const line of log.split("\n")) { const m = /^Ratchet-raise:\s+(\S+)\s+(.+)$/.exec(line); if (m && !out.has(m[1]!)) out.set(m[1]!, m[2]!.trim()); }
  return out;
}
function writeBaseline(file: string, b: Baseline): void { writeFileSync(file, JSON.stringify({ counts: Object.fromEntries(KEYS.map((k) => [k, b.counts[k]])), history: b.history }, null, 2) + "\n"); }
export async function run(args = process.argv.slice(2)): Promise<number> {
  let o: Opts;
  try { o = parseArgs(args); } catch (e) { console.error(`ratchets: ${String(e)}`); return 1; }
  let counts: Record<Key, number>;
  try { counts = await measure(o.root); } catch (e) { console.error(`ratchets: ${String(e)}`); return 1; }
  if (o.init) { writeBaseline(o.baseline, { counts, history: [] }); console.log(format(counts)); return 0; }
  if (!existsSync(o.baseline)) { console.error(`ratchets: baseline ${o.baseline} is missing. Run bash scripts/ratchets.sh --init and commit the baseline.`); return 1; }
  let baseline: Baseline;
  try { baseline = JSON.parse(readFileSync(o.baseline, "utf8")) as Baseline; } catch (e) { console.error(`ratchets: cannot read baseline ${o.baseline}: ${String(e)}`); return 1; }
  const base = getBase(o.root, o.base);
  // Checking main itself after a landing, base is HEAD: also compare with the commit before, so a committed hand raise still shows.
  const atHead = !!base && git(o.root, ["rev-parse", "--verify", "-q", `${base}^{commit}`], true) === git(o.root, ["rev-parse", "HEAD"], true);
  const previous = atHead ? git(o.root, ["rev-parse", "--verify", "-q", "HEAD~1"], true) : "";
  const committed = [base, previous].flatMap((ref) => (ref ? readBaseBaseline(o.root, ref)?.counts ?? [] : []));
  const reasons = trailerReasons(o.root, previous || base);
  const next = { counts: { ...baseline.counts }, history: [...(baseline.history ?? [])] }; let failed = false, changed = false;
  for (const key of KEYS) {
    const old = baseline.counts?.[key];
    if (typeof old !== "number") { console.error(`ratchets: baseline has no numeric ${key}. Run bash scripts/ratchets.sh --init.`); failed = true; continue; }
    const current = counts[key];
    const lowest = Math.min(...committed.map((c) => c[key]).filter((n) => typeof n === "number"));
    if (old > lowest && !reasons.has(key)) { console.error(`ratchets: baseline for ${key} was hand-raised from ${lowest} to ${old}; add Ratchet-raise: ${key} <reason> to the commit message.`); failed = true; }
    if (current > old) {
      const reason = reasons.get(key);
      if (!reason) { console.error(`ratchets: ${key} rose from ${old} to ${current}. Remove what was added, or state why: add the line "Ratchet-raise: ${key} <reason>" to the commit message, then run bash scripts/ratchets.sh and commit scripts/ratchets-baseline.json.`); failed = true; }
      else if (o.noWrite) { console.error(`ratchets: ${key} is ${current}, above baseline ${old}; run bash scripts/ratchets.sh and commit scripts/ratchets-baseline.json.`); failed = true; }
      else { next.counts[key] = current; next.history.push({ count: key, from: old, to: current, reason }); changed = true; }
    } else if (current < old) { next.counts[key] = current; changed = true; if (o.noWrite) console.log(`ratchets: ${key} decreased from ${old} to ${current}; baseline would be lowered.`); }
  }
  if (failed) return 1;
  if (changed && !o.noWrite) writeBaseline(o.baseline, next);
  console.log(format(counts)); return 0;
}
function format(c: Record<Key, number>): string { return `ratchets: ${KEYS.map((k) => `${k}=${c[k]}`).join(" ")}`; }
if (import.meta.main) process.exit(await run());
