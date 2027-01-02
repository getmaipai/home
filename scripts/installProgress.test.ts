// The install progress page: the placeholder server and the status file the installers write (scripts/lib/install-progress/).
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { COPY, handle, pageHtml, readStatus, STATUS_ROUTE } from "./lib/install-progress/server";

const repo = resolve(import.meta.dir, "..");
const lib = join(repo, "scripts/lib/install-progress/progress.sh");
const dirs: string[] = [];
const scratch = () => { const d = mkdtempSync(join(tmpdir(), "install-progress-")); dirs.push(d); return d; };
const port = () => 19000 + Math.floor(Math.random() * 900);
afterAll(() => { for (const d of dirs) { Bun.spawnSync(["bash", "-c", `source '${lib}'; PROGRESS_DIR='${d}'; progress_release`]); rmSync(d, { recursive: true, force: true }); } });

function bash(script: string, env: Record<string, string> = {}) {
  const r = Bun.spawnSync(["bash", "-c", `set -euo pipefail; source '${lib}'; ${script}`], { env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" });
  return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
}

test("status falls back to a plain running state when the file is missing or half written", () => {
  const d = scratch();
  expect(readStatus(d)).toMatchObject({ installProgress: true, state: "running" });
  writeFileSync(join(d, "status.json"), '{"state":"runn');
  expect(readStatus(d)).toMatchObject({ installProgress: true, state: "running" });
});

test("every path but the status route answers 503 with the page, so a health check never passes", async () => {
  const d = scratch();
  writeFileSync(join(d, "status.json"), JSON.stringify({ state: "running", title: "the MaiPai Stack", percent: 40 }));
  for (const path of ["/", "/healthz", "/admin/", "/anything/deep"]) {
    const res = handle(new Request(`http://x${path}`), d, "fallback");
    expect(res.status).toBe(503);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(await res.text()).toContain("the MaiPai Stack is updating");
  }
  expect(handle(new Request("http://x/", { method: "HEAD" }), d, "t").status).toBe(503);
  const status = handle(new Request(`http://x${STATUS_ROUTE}`), d, "t");
  expect(status.status).toBe(200);
  expect(await status.json()).toMatchObject({ installProgress: true, percent: 40 });
});

test("the page is self-contained, themed by kit tokens, and escapes the title", () => {
  const html = pageHtml('<b>"x"</b>');
  expect(html).not.toContain('<b>"x"');
  expect(html).toContain("<title>bx/b is updating</title>");
  expect(html).toContain("var(--primary)");
  expect(html).toContain(":root.dark{");
  expect(html).toContain("maipai.shell.palette");
  expect(html).toContain("maipai.stack.admin.theme");
  expect(html).not.toMatch(/<script[^>]+src=|<link[^>]+href=|https?:\/\//);
  expect(html).toContain("location.reload()");
});

test("inline page script resolves system and explicit light appearance modes", () => {
  const html = pageHtml("MaiPai Home");
  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  expect(script).toBeTruthy();
  for (const [mode, expected] of [["system", "dark"], ["light", "light"]] as const) {
    const root = { className: "" };
    const storage = { getItem: (key: string) => key === "maipai.shell.palette" ? JSON.stringify({ look: "neutral", dark: false, mode }) : null };
    const matchMedia = () => ({ matches: true, addEventListener: () => {} });
    const run = new Function("localStorage", "matchMedia", "document", script!);
    run(storage, matchMedia, { documentElement: root });
    expect(root.className).toBe(expected);
  }
});

test("the page carries the mark, and the app's update card uses the same words", () => {
  const html = pageHtml("MaiPai Home");
  expect(html).toContain('class="mark light-only"');
  expect(html).toContain('class="mark dark-only"');
  const card = readFileSync(join(repo, "frontend/src/shell/UpdateOverlay.tsx"), "utf8");
  for (const words of Object.values(COPY)) expect(card).toContain(words);
});

test("progress.sh writes valid status JSON for steps, done and failed", () => {
  const d = scratch();
  const r = bash(`progress_init '${d}' 'MaiPai Home' 'stop:Stopping' 'build:Building_the_app'; progress_step build 30 60 45 'Building "the" app.'; progress_fail 'Run it again.'`);
  expect(r.code).toBe(0);
  const s = JSON.parse(readFileSync(join(d, "status.json"), "utf8"));
  expect(s).toMatchObject({ state: "failed", title: "MaiPai Home", step: "build", hint: "Run it again." });
  expect(s.steps).toEqual([{ id: "stop", label: "Stopping" }, { id: "build", label: "Building the app" }]);
  expect(bash(`progress_init '${d}' T 'a:A'; progress_step a 10 20 5 'Working.'; cat '${d}/status.json'`).out).toContain('"message":"Working."');
  bash(`progress_init '${d}' T 'a:A'; progress_done`);
  expect(JSON.parse(readFileSync(join(d, "status.json"), "utf8"))).toMatchObject({ state: "done", percent: 100 });
});

test("hold takes a port once its service lets go, serves progress, and release frees it", async () => {
  const d = scratch();
  const p = port();
  const real = Bun.serve({ port: p, hostname: "127.0.0.1", fetch: () => new Response("real") });
  expect(bash(`progress_init '${d}' 'MaiPai Home' 'a:A'; progress_step a 10 20 5 'Hello.'; progress_hold ${p} 127.0.0.1`).code).toBe(0);
  expect(await (await fetch(`http://127.0.0.1:${p}/`)).text()).toBe("real");
  real.stop(true);
  let res: Response | undefined;
  for (let i = 0; i < 40 && !res; i++) {
    try { const r = await fetch(`http://127.0.0.1:${p}/`); if (r.status === 503) res = r; } catch { /* not up yet */ }
    if (!res) await Bun.sleep(150);
  }
  expect(res?.status).toBe(503);
  expect(await (await fetch(`http://127.0.0.1:${p}${STATUS_ROUTE}`)).json()).toMatchObject({ message: "Hello." });
  expect(bash(`PROGRESS_DIR='${d}'; progress_release`).code).toBe(0);
  expect(existsSync(join(d, `${p}.pid`))).toBe(false);
  let gone = false;
  for (let i = 0; i < 30 && !gone; i++) { try { await fetch(`http://127.0.0.1:${p}/`); await Bun.sleep(100); } catch { gone = true; } }
  expect(gone).toBe(true);
});

test("hold without bun or a missing server file is a quiet no-op", () => {
  const d = scratch();
  const r = bash(`progress_init '${d}' T 'a:A'; progress_hold 19999 127.0.0.1; progress_release`, { MAIPAI_PROGRESS_SERVER: "/nonexistent/server.ts" });
  expect(r.code).toBe(0);
});

// How scripts/install.sh uses it: the order is what keeps the page honest and the install working.
test("install.sh holds the chosen port, steps aside for the preflight, and lets go before Home starts", () => {
  const src = readFileSync(join(repo, "scripts/install.sh"), "utf8");
  const at = (needle: string) => { const i = src.indexOf(needle); expect(i).toBeGreaterThan(0); return i; };
  const chosen = at('port=$(find_free_port "$want_port")');
  const begin = at('home_progress_begin "$install_root" "$port"');
  const preflight = at('run_install_preflight "$bun_bin"');
  const release = at("hp_release   # Home takes the port back");
  const daemon = at('install_launchd_daemon "$install_root" "$bun_bin" "$port"');
  expect(begin).toBeGreaterThan(chosen);   // find_free_port would move Home to the next port if the placeholder already held this one
  expect(begin).toBeLessThan(preflight);
  expect(release).toBeGreaterThan(preflight);
  expect(release).toBeLessThan(daemon);    // the real service needs the port
  // Every failing exit releases it before anything else, so the restarted old Home finds its port and no placeholder outlives the run.
  expect(src).toContain('progress_fail "Run the installer again; it picks up where it stopped."; hp_release; fi');
});
