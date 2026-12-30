import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const script = join(import.meta.dir, "ratchets.ts");
function cmd(cwd: string, args: string[]) { return spawnSync(args[0]!, args.slice(1), { cwd, encoding: "utf8", timeout: 12_000 }); }
function put(root: string, path: string, text: string) { const p = join(root, path); mkdirSync(join(p, ".."), { recursive: true }); writeFileSync(p, text); }
function git(root: string, ...args: string[]) { const r = cmd(root, ["git", ...args]); if (r.status !== 0) throw new Error(r.stderr); }
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "ratchets-"));
  git(root, "init", "-q"); git(root, "config", "user.email", "ratchet@test.invalid"); git(root, "config", "user.name", "Ratchet Test");
  put(root, "backend/src/routes.ts", 'import { Hono } from "hono"; const app = new Hono(); app.get("/one", () => "ok");\n');
  put(root, "backend/src/schema.ts", 'sqliteTable("one", {});\n');
  put(root, "backend/src/settings/homeKeys.ts", 'export const keys = [{ key: "home.one", scope: "home" }];\n');
  put(root, "backend/src/a.ts", 'import "./b"; export const a = 1;\n'); put(root, "backend/src/b.ts", 'import "./a"; export const b = 1;\n');
  put(root, "frontend/src/one.ts", "export const one = 1;\n");
  const base = join(root, "scripts/ratchets-baseline.json"); mkdirSync(join(root, "scripts"), { recursive: true });
  git(root, "add", "."); git(root, "commit", "-qm", "fixture");
  let r = cmd(root, ["bun", script, "--root", root, "--baseline", base, "--init"]); expect(r.status).toBe(0);
  git(root, "add", "."); git(root, "commit", "-qm", "baseline"); git(root, "tag", "ratchet-base");
  return { root, base, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
function run(f: ReturnType<typeof fixture>, ...args: string[]) { return cmd(f.root, ["bun", script, "--root", f.root, "--baseline", f.base, "--base", "ratchet-base", ...args]); }
function commit(f: ReturnType<typeof fixture>, message: string) { git(f.root, "add", "."); git(f.root, "commit", "-qm", message); }

describe("ratchets", () => {
  test("a copy without git still counts its large files", () => {
    const f = fixture();
    try {
      put(f.root, "backend/src/big.ts", "export const x = 1;\n".repeat(1600));
      put(f.root, "backend/node_modules/dep/huge.js", "1;\n".repeat(1600));
      rmSync(join(f.root, ".git"), { recursive: true, force: true });
      const r = cmd(f.root, ["bun", script, "--root", f.root, "--baseline", f.base, "--no-write"]);
      expect(r.stdout + r.stderr).toContain("large_files_backend rose from 0 to 1.");
    } finally { f.cleanup(); }
  });
  test("clean passes and counts type-only and dynamic imports as no cycle edges", () => {
    const f = fixture(); try {
      put(f.root, "backend/src/type.ts", 'import { type B } from "./dynamic"; export type T = B;\n');
      put(f.root, "backend/src/dynamic.ts", 'void import("./type"); export type B = string;\n'); commit(f, "types and dynamic");
      const r = run(f, "--no-write"); expect(r.status).toBe(0); expect(r.stdout).toContain("loop_backend=2");
    } finally { f.cleanup(); }
  });
  test("counts OpenAPIHono routes, both verb calls and openapi() registrations, but not schema names", () => {
    const f = fixture(); try {
      put(f.root, "backend/src/open.ts", 'const r = new OpenAPIHono(); r.openapi(createRoute({ method: "get", path: "/a" }), (c) => c); r.get("/b", (c) => c); export const s = z.object({}).openapi("Name"); export function mount(x: OpenAPIHono<Env>) { x.openapi(route, handler); } const f = apiRouter(); f.delete("/c", (c) => c);\n'); commit(f, "openapi routes\n\nRatchet-raise: routes fixture");
      const r = run(f); expect(r.status).toBe(0); expect(r.stdout).toContain("routes=5 ");
    } finally { f.cleanup(); }
  });
  test("a hand-raised baseline already committed on the base commit is still caught", () => {
    const f = fixture(); try {
      const b = JSON.parse(readFileSync(f.base, "utf8")); b.counts.routes = 9; writeFileSync(f.base, JSON.stringify(b)); commit(f, "raise by hand");
      const r = cmd(f.root, ["bun", script, "--root", f.root, "--baseline", f.base, "--base", "HEAD", "--no-write"]); expect(r.status).toBe(1); expect(r.stderr).toContain("hand-raised");
    } finally { f.cleanup(); }
  });
  test("rise fails without a trailer, trailer updates baseline and history", () => {
    const f = fixture(); try {
      put(f.root, "backend/src/routes.ts", 'import { Hono } from "hono"; const app = new Hono(); app.get("/one", () => "ok"); app.post("/two", () => "ok");\n'); commit(f, "add route");
      let r = run(f); expect(r.status).toBe(1); expect(r.stderr).toContain("routes rose from 1 to 2");
      git(f.root, "commit", "--amend", "-qm", "add route\n\nRatchet-raise: routes fixture expansion");
      r = run(f); expect(r.status).toBe(0); const b = JSON.parse(readFileSync(f.base, "utf8")); expect(b.counts.routes).toBe(2); expect(b.history.at(-1)).toEqual({ count: "routes", from: 1, to: 2, reason: "fixture expansion" });
    } finally { f.cleanup(); }
  });
  test("no-write rejects authorized stale baseline", () => {
    const f = fixture(); try {
      put(f.root, "backend/src/routes.ts", 'import { Hono } from "hono"; const app = new Hono(); app.get("/one", () => "ok"); app.post("/two", () => "ok");\n'); commit(f, "route\n\nRatchet-raise: routes planned addition");
      const r = run(f, "--no-write"); expect(r.status).toBe(1); expect(r.stderr).toContain("run bash scripts/ratchets.sh");
    } finally { f.cleanup(); }
  });
  test("hand-raised baseline fails and reductions lower it", () => {
    const f = fixture(); try {
      const b = JSON.parse(readFileSync(f.base, "utf8")); b.counts.routes = 3; writeFileSync(f.base, JSON.stringify(b));
      let r = run(f); expect(r.status).toBe(1); expect(r.stderr).toContain("hand-raised");
      b.counts.routes = 1; writeFileSync(f.base, JSON.stringify(b));
      put(f.root, "backend/src/routes.ts", 'import { Hono } from "hono"; const app = new Hono();\n'); commit(f, "remove route");
      r = run(f); expect(r.status).toBe(0); expect(JSON.parse(readFileSync(f.base, "utf8")).counts.routes).toBe(0);
    } finally { f.cleanup(); }
  });
});
