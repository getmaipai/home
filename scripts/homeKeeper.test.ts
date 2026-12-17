// HOME-KEEPER-01 slice K4 and the acceptance run: the keeper loop (scripts/keeper/maipai-home-keeper) with a stub probe
// and a fake clock, then the real install.sh --repair on a temporary root. Nothing here loads launchd or writes outside tmp.
import { describe, test, expect, setDefaultTimeout, afterAll } from "bun:test";
import { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

setDefaultTimeout(60_000);
const repo = resolve(import.meta.dir, "..");
const KEEPER = join(repo, "scripts/keeper/maipai-home-keeper");
const INSTALL_SH = join(repo, "scripts/install.sh");
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "keeper-loop-"));
  dirs.push(root);
  mkdirSync(join(root, "data/local-app"), { recursive: true });
  mkdirSync(join(root, "status"), { recursive: true });
  mkdirSync(join(root, "backend/src/db"), { recursive: true });
  writeFileSync(join(root, "backend/src/db/schema-version.ts"), "export const CURRENT_SCHEMA_VERSION = 187;\n");
  writeFileSync(join(root, ".installed-tag"), "v0.1.5\n");
  return root;
}

// The stubs: the clock is $root/now, Home is up when $root/up exists, and each repair is logged and answers from $root/repair-rc.
function run(root: string, script: string) {
  const prelude = `set -u; export KEEPER_ROOT="${root}" KEEPER_STATUS_DIR="${root}/status" KEEPER_BEAT=0.05
source "${KEEPER}"
keeper_now() { cat "${root}/now" 2>/dev/null || echo 1000; }
keeper_probe() { [ -f "${root}/up" ]; }
keeper_installing() { [ -f "${root}/installing" ]; }
keeper_disabled() { [ -f "${root}/disabled" ]; }
keeper_home_age() { cat "${root}/age" 2>/dev/null || true; }
keeper_repair() { echo "$MAIPAI_REPAIR_STEPS" >> "${root}/repairs"; cp "${root}/status/status.json" "${root}/status-during" 2>/dev/null; cat "${root}/repair-result" 2>/dev/null > "$MAIPAI_REPAIR_RESULT"; return "$(cat "${root}/repair-rc" 2>/dev/null || echo 1)"; }
at() { echo "$1" > "${root}/now"; keeper_tick; }
misses() { local t; for t in "$@"; do at "$t"; done; }
`;
  const r = Bun.spawnSync(["bash", "-c", prelude + script], { stdout: "pipe", stderr: "pipe" });
  return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
}
const repairs = (root: string) => existsSync(join(root, "repairs")) ? readFileSync(join(root, "repairs"), "utf8").trim().split("\n") : [];
const status = (root: string) => JSON.parse(readFileSync(join(root, "status/status.json"), "utf8"));

describe("K4 the keeper loop", () => {
  test("three misses start one repair; two do not", () => {
    const root = fixture();
    run(root, "misses 1000 1020");
    expect(repairs(root)).toEqual([]);
    expect(status(root).state).toBe("ok");
    run(root, "at 1040");
    expect(repairs(root)).toEqual(["cleanup restart reinstall"]);
    expect(JSON.parse(readFileSync(join(root, "status-during"), "utf8")).state).toBe("repairing");
    expect(status(root).state).toBe("down");
    expect(status(root).downSince).toBe(1040);
    expect(statSync(join(root, "status/status.json")).mode & 0o777).toBe(0o644);
  });

  test("a young process is not counted", () => {
    const root = fixture();
    writeFileSync(join(root, "age"), "30\n");
    run(root, "misses 1000 1020 1040 1060");
    expect(repairs(root)).toEqual([]);
  });

  test("a process that keeps restarting young is still repaired after five minutes", () => {
    const root = fixture();
    writeFileSync(join(root, "age"), "30\n");
    run(root, "misses 1000 1100 1200 1300 1320 1340");
    expect(repairs(root)).toHaveLength(1);
  });

  test("a recovery after giving up keeps why, and a pause or lock from before the last start is ignored", () => {
    const root = fixture();
    writeFileSync(join(root, "repair-result"), "step=restart result=port_held reinstalled=0\n");
    run(root, `misses 1000 1020 1040 1060 1080 1100 1120 1140 1160; touch "${root}/up"; at 1180`);
    expect(status(root)).toMatchObject({ state: "repaired", result: "port_held" });
    mkdirSync(join(root, ".keeper"));
    writeFileSync(join(root, ".keeper/paused-until"), "4102444800\n");
    writeFileSync(join(root, ".install.lock"), `${process.pid}\n`);
    run(root, `keeper_boot_time() { echo 9999999999; }; rm -f "${root}/up" "${root}/repairs"; rm -f "${root}/status/state"; misses 1000 1020 1040`);
    expect(repairs(root)).toHaveLength(1);
  });

  test("one cleanup, two restarts, one reinstall per outage, then needs_you", () => {
    const root = fixture();
    writeFileSync(join(root, "repair-result"), "step=reinstall result=still_down reinstalled=1\n");
    run(root, "misses 1000 1020 1040 1060 1080 1100 1120 1140 1160 1180 1200 1220");
    expect(repairs(root)).toEqual(["cleanup restart reinstall", "restart"]);
    expect(status(root).state).toBe("needs_you");
  });

  test("a failed reinstall goes straight to needs_you", () => {
    const root = fixture();
    writeFileSync(join(root, "repair-result"), "step=reinstall result=install_failed reinstalled=1\n");
    writeFileSync(join(root, "repair-rc"), "1\n");
    run(root, "misses 1000 1020 1040 1060 1080 1100");
    expect(repairs(root)).toHaveLength(1);
    expect(status(root)).toMatchObject({ state: "needs_you", result: "install_failed" });
  });

  test("a fourth episode in 24 hours gives needs_you and repairs nothing", () => {
    const root = fixture();
    writeFileSync(join(root, "repair-rc"), "0\n");
    writeFileSync(join(root, "repair-result"), "step=restart result=ok reinstalled=0\n");
    const episode = (t: number) => `rm -f "${root}/up"; misses ${t} ${t + 20} ${t + 40}; touch "${root}/up"; at ${t + 60}; at ${t + 2000}`;
    run(root, [1000, 5000, 9000].map(episode).join("; "));
    expect(repairs(root)).toHaveLength(3);
    expect(status(root).state).toBe("ok");
    run(root, `rm -f "${root}/up"; misses 13000 13020 13040 13060 13080 13100`);
    expect(repairs(root)).toHaveLength(3);
    expect(status(root).state).toBe("needs_you");
    run(root, `touch "${root}/up"; at 14000; at 15900`);
    expect(status(root).state).toBe("ok");
  });

  test("repaired shows until 30 healthy minutes, keeping when it went down", () => {
    const root = fixture();
    writeFileSync(join(root, "repair-rc"), "0\n");
    writeFileSync(join(root, "repair-result"), "step=restart result=ok reinstalled=0 restart_s=12\n");
    run(root, `misses 1000 1020 1040; touch "${root}/up"; at 1060`);
    expect(status(root)).toMatchObject({ state: "repaired", step: "restart", result: "ok", downSince: 1040, tag: "v0.1.5", schema: 187, timings: { restart: 12 } });
    run(root, "at 2900");
    expect(status(root).state).toBe("ok");
  });

  for (const [name, setup] of [
    ["a live install lock", (r: string) => writeFileSync(join(r, ".install.lock"), `${process.pid}\n`)],
    ["a fresh maintenance flag", (r: string) => writeFileSync(join(r, "data/local-app/maintenance.json"), '{"until":2000,"reason":"install"}')],
    ["paused-until", (r: string) => { mkdirSync(join(r, ".keeper")); writeFileSync(join(r, ".keeper/paused-until"), "2000\n"); }],
    ["a ship or install process", (r: string) => writeFileSync(join(r, "installing"), "")],
    ["a disabled service", (r: string) => writeFileSync(join(r, "disabled"), "")],
  ] as const) {
    test(`${name} stands it down, and the heartbeat carries on`, () => {
      const root = fixture();
      setup(root);
      run(root, "misses 1000 1020 1040 1060 1080");
      expect(repairs(root)).toEqual([]);
      expect(status(root)).toMatchObject({ state: "ok", heartbeat: 1080 });
    });
  }

  test("a repair that found the installer busy is not counted", () => {
    const root = fixture();
    writeFileSync(join(root, "repair-rc"), "75\n");
    run(root, "misses 1000 1020 1040 1060 1080 1100 1120 1140 1160");
    expect(repairs(root)).toEqual(Array(3).fill("cleanup restart reinstall"));
    expect(status(root).state).toBe("down");
  });

  test("the port is read from the service file, default 3000", () => {
    const root = fixture();
    expect(run(root, `HOME_PLIST="${root}/none" keeper_port darwin`).out.trim()).toBe("3000");
    writeFileSync(join(root, "p.plist"), "<key>PORT</key><string>4111</string>\n");
    expect(run(root, `HOME_PLIST="${root}/p.plist" keeper_port darwin`).out.trim()).toBe("4111");
  });

  test("a healthy day is written to known-good once", () => {
    const root = fixture();
    mkdirSync(join(root, "scripts"), { recursive: true });
    writeFileSync(join(root, "scripts/install.sh"), readFileSync(INSTALL_SH));
    run(root, `touch "${root}/up"; at 100000; at 100020; at 190000`);
    expect(readFileSync(join(root, "known-good.jsonl"), "utf8").trim().split("\n")).toHaveLength(2);
  });
});

describe("acceptance: a schema-ahead database and a stale progress server", () => {
  test("is repaired within 5 minutes with one down episode and the database unchanged", async () => {
    const root = fixture();
    writeFileSync(join(root, "backend/src/db/schema-version.ts"), "export const CURRENT_SCHEMA_VERSION = 185;\n");
    writeFileSync(join(root, "backend/src/index.ts"), "");
    for (const d of ["backend/node_modules", "node_modules", ".bun/bin", "scripts/lib/install-progress"]) mkdirSync(join(root, d), { recursive: true });
    writeFileSync(join(root, ".bun/bin/bun"), `#!/bin/sh\nexec "${process.execPath}" "$@"\n`);
    chmodSync(join(root, ".bun/bin/bun"), 0o755);
    const db = new Database(join(root, "data/hub.db"));
    db.run("PRAGMA user_version = 187");
    db.close();
    const before = readFileSync(join(root, "data/hub.db"));
    writeFileSync(join(root, "known-good.jsonl"), '{"tag":"v0.1.6","schema":187,"healthyAt":"2026-12-01T00:00:00Z"}\n');
    const server = join(root, "scripts/lib/install-progress/server.ts");
    const port = 19900 + Math.floor(Math.random() * 90);
    writeFileSync(server, `Bun.serve({ port: ${port}, hostname: "127.0.0.1", fetch: () => new Response("installing", { status: 503 }) });\n`);
    writeFileSync(join(root, "home.plist"), `<key>PORT</key><string>${port}</string>\n`);
    const stale = Bun.spawn([process.execPath, server]);
    const helper = join(root, "helper");
    // The helper's --repair, minus the root mirror: the same install.sh function, with launchctl and the reinstall faked.
    writeFileSync(helper, `#!/usr/bin/env bash
set -euo pipefail
source "${INSTALL_SH}"
launchctl() { [ "$1" != print ]; }
HEALTH_TRIES=2
repair_install() { printf 'export const CURRENT_SCHEMA_VERSION = 187;\\n' > "${root}/backend/src/db/schema-version.ts"; printf '%s\\n' "$1" > "${root}/.installed-tag"; touch "${root}/up"; }
repair_home_answers() { [ -f "${root}/up" ]; }
repair_wait_home() { repair_home_answers; }
run_repair darwin
`);
    chmodSync(helper, 0o755);
    try {
      await Bun.sleep(500);
      const r = run(root, `unset -f keeper_repair; source "${KEEPER}"
keeper_now() { cat "${root}/now"; }; keeper_installing() { false; }; keeper_disabled() { false; }; keeper_home_age() { true; }; keeper_probe() { [ -f "${root}/up" ]; }
export HOME_PLIST="${root}/home.plist" KEEPER_HELPER="${helper}" MAIPAI_INSTALL_ROOT="${root}"
states=""; for t in 1000 1020 1040 1060 1080; do at $t; states="$states $(sed -n 's/.*"state":"\\([a-z_]*\\)".*/\\1/p' "${root}/status/status.json")"; done; echo "$states"`);
      expect(r.out.trim().split("\n").at(-1)!.trim()).toBe("ok ok down repaired repaired");
      await Promise.race([stale.exited, Bun.sleep(3000)]);
      expect(stale.exitCode !== null || stale.signalCode !== null).toBe(true);
      expect(readFileSync(join(root, ".installed-tag"), "utf8").trim()).toBe("v0.1.6");
      expect(readFileSync(join(root, "data/hub.db")).equals(before)).toBe(true);
      expect(status(root)).toMatchObject({ result: "ok", step: "reinstall", downSince: 1040 });
    } finally { stale.kill(); }
  });
});
