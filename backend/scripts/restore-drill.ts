#!/usr/bin/env bun
import "../../scripts/runTemp";
import { mkdtempSync, mkdirSync, rmSync, appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { Database } from "bun:sqlite";

const ROOT = join(import.meta.dir, "../..");
const TIMEOUT = 60_000;
const started = Date.now();
const steps: Array<{ name: string; seconds: number }> = [];
function step(name: string, at: number) { const seconds = (Date.now() - at) / 1000; steps.push({ name, seconds }); console.log(`[restore-drill] ${name}: ${seconds.toFixed(1)} s`); }
async function port(): Promise<number> {
  const server = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const selected = server.port;
  server.stop(true);
  return selected;
}
async function ready(p: number, child: ChildProcess, dataDir: string): Promise<void> {
  let log = "";
  child.stdout?.on("data", (chunk) => { log += chunk.toString(); });
  child.stderr?.on("data", (chunk) => { log += chunk.toString(); });
  const until = Date.now() + TIMEOUT;
  while (Date.now() < until) {
    if (child.exitCode !== null) {
      const files = join(dataDir, "logs");
      const diskLog = existsSync(files) ? readdirSync(files).filter((name) => name.endsWith(".log")).map((name) => readFileSync(join(files, name), "utf8")).join("\n") : "";
      throw new Error(`hub exited early (${child.exitCode}): ${log}\n${diskLog}`);
    }
    try { if ((await fetch(`http://127.0.0.1:${p}/api/auth/profiles`)).ok) return; } catch {}
    await Bun.sleep(200);
  }
  throw new Error(`hub on ephemeral port ${p} did not start within ${TIMEOUT}ms`);
}
function startHub(data: string, backups: string, keystore: string, p: number): ChildProcess {
  mkdirSync(data, { recursive: true }); mkdirSync(backups, { recursive: true }); mkdirSync(keystore, { recursive: true });
  return spawn("bun", ["run", "src/index.ts"], { cwd: join(ROOT, "backend"), env: { ...process.env,
    MAIPAI_DATA_DIR: data, MAIPAI_BACKUP_DIR: backups, MAIPAI_KEYSTORE_BACKEND: "file", MAIPAI_KEYS_DIR: keystore,
    MAIPAI_TEST_ALLOW_MULTIPLE_HUBS: "1", MAIPAI_MDNS: "off", PORT: String(p), HOST: "127.0.0.1", NODE_ENV: "production" }, stdio: ["ignore", "pipe", "pipe"] });
}
async function stop(child?: ChildProcess): Promise<void> { if (!child || child.exitCode !== null) return; child.kill("SIGTERM"); await new Promise<void>((resolve) => { const t = setTimeout(resolve, 3000); child.once("exit", () => { clearTimeout(t); resolve(); }); }); if (child.exitCode === null) child.kill("SIGKILL"); }
async function api(p: number, path: string, init?: RequestInit): Promise<Response> { return fetch(`http://127.0.0.1:${p}${path}`, init); }
function sqlRows(path: string) {
  const db = new Database(path, { readonly: true });
  try { return Object.fromEntries(["people", "conversations", "memory_records"].map((table) => [table, db.query(`select id from ${table} order by id`).all().map((x) => (x as { id: string }).id)])); }
  finally { db.close(); }
}
async function assertOk(res: Response, label: string): Promise<unknown> { if (!res.ok) throw new Error(`${label}: HTTP ${res.status}: ${await res.text()}`); return res.json(); }

async function main(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "maipai-restore-drill-"));
  let source: ChildProcess | undefined, target: ChildProcess | undefined;
  let outcome = "FAIL";
  try {
    const sourceData = join(root, "source-data"), sourceBackups = join(root, "source-backups"), sourceKeys = join(root, "source-keys");
    const targetData = join(root, "target-data"), targetBackups = join(root, "target-backups"), targetKeys = join(root, "target-keys");
    let t = Date.now(); const sourcePort = await port(); source = startHub(sourceData, sourceBackups, sourceKeys, sourcePort); await ready(sourcePort, source, sourceData); step("source hub boot", t);
    t = Date.now();
    const setup = await api(sourcePort, "/api/auth/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ displayName: "Sage", secret: "restore-drill-secret" }) });
    await assertOk(setup, "seed source owner");
    const sourceProfile = (await (await api(sourcePort, "/api/auth/profiles")).json()) as Array<{ id: string }>;
    const owner = sourceProfile[0]?.id; if (!owner) throw new Error("source setup created no owner");
    const db = new Database(join(sourceData, "hub.db"));
    try {
      const now = new Date().toISOString();
      db.query("INSERT INTO people (id, display_name, role, avatar_seed, source, local_only, created_at, updated_at, hlc) VALUES (?, 'Marlow', 'adult', 'restore-drill', 'hub', 0, ?, ?, '1:0:drill2')").run("person-drillmarlow", now, now);
      db.query("INSERT INTO conversations (id, person_id, surface, placement, mode, title, status, source, hlc, created_at, updated_at) VALUES ('conv-drillchat1', ?, 'chat', 'chat', 'chat', 'Restore drill chat', 'open', 'hub', '1:0:drillchat', ?, ?)").run(owner, now, now);
      db.query("INSERT INTO memory_records (id, record_kind, text, category, tier, status, scope, source, importance, created_at, last_used_at, hlc) VALUES ('mem-drillmemory1', 'memory', 'Restore drill remembers this household.', 'fact', 'durable', 'active', 'household', 'restore-drill', 0.8, ?, ?, '1:0:drillmemory')").run(now, now);
    } finally { db.close(); }
    step("seed people, chat, memory", t);

    t = Date.now();
    const cookie = setup.headers.get("set-cookie")?.split(";")[0];
    const kit = await api(sourcePort, "/api/backups/emergency-kit", { headers: cookie ? { cookie } : {} });
    const kitBody = await assertOk(kit, "read source emergency kit") as { backupKeyHex: string };
    const made = await api(sourcePort, "/api/backups/run", { method: "POST", headers: cookie ? { cookie, "content-type": "application/json" } : { "content-type": "application/json" }, body: "{}" });
    const backup = await assertOk(made, "create source backup") as { filename: string };
    step("create backup and read emergency kit", t);
    const expected = sqlRows(join(sourceData, "hub.db"));
    await stop(source); source = undefined;

    t = Date.now(); const targetPort = await port(); target = startHub(targetData, targetBackups, targetKeys, targetPort); await ready(targetPort, target, targetData); step("empty target hub boot", t);
    t = Date.now();
    await assertOk(await api(targetPort, "/api/setup/restore/key", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: kitBody.backupKeyHex }) }), "import restore key");
    const encrypted = readFileSync(join(sourceBackups, backup.filename));
    await assertOk(await api(targetPort, `/api/setup/restore/backups/${encodeURIComponent(backup.filename)}`, { method: "PUT", headers: { "content-type": "application/octet-stream" }, body: encrypted }), "upload backup");
    await assertOk(await api(targetPort, "/api/setup/restore/stage", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ filename: backup.filename }) }), "stage restore");
    step("import key, upload, stage", t);
    await stop(target); target = undefined;
    t = Date.now(); target = startHub(targetData, targetBackups, targetKeys, targetPort); await ready(targetPort, target, targetData); step("restart and apply staged restore", t);
    t = Date.now();
    const actual = sqlRows(join(targetData, "hub.db"));
    for (const table of ["people", "conversations", "memory_records"] as const) {
      const a = actual[table] as string[], e = expected[table] as string[];
      if (a.length !== e.length || a.some((id, i) => id !== e[i])) throw new Error(`${table} mismatch: expected ${e.length} ids, got ${a.length}`);
    }
    if (!(actual.people as string[]).includes("person-drillmarlow") || !(actual.conversations as string[]).includes("conv-drillchat1") || !(actual.memory_records as string[]).includes("mem-drillmemory1")) throw new Error("seeded restore sentinels are missing");
    step("compare people, chats and memories", t);
    outcome = "PASS";
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    if (process.env.RESTORE_DRILL_NO_LOG !== "1") {
      const log = join(ROOT, "data-scratch/restore-drill.log"); mkdirSync(join(ROOT, "data-scratch"), { recursive: true });
      const sha = Bun.spawnSync(["git", "rev-parse", "--short", "HEAD"], { cwd: ROOT }).stdout.toString().trim();
      appendFileSync(log, `${new Date().toISOString().slice(0, 10)} ${sha} ${outcome} ${seconds}\n`);
    }
  } finally {
    await stop(source); await stop(target); rmSync(root, { recursive: true, force: true });
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    console.log(`[restore-drill] ${outcome} - ${seconds} s total`);
    if (outcome !== "PASS" && process.env.RESTORE_DRILL_NO_LOG !== "1") {
      const log = join(ROOT, "data-scratch/restore-drill.log"); mkdirSync(join(ROOT, "data-scratch"), { recursive: true });
      const sha = Bun.spawnSync(["git", "rev-parse", "--short", "HEAD"], { cwd: ROOT }).stdout.toString().trim();
      appendFileSync(log, `${new Date().toISOString().slice(0, 10)} ${sha} ${outcome} ${seconds}\n`);
    }
  }
  if (outcome !== "PASS") process.exitCode = 1;
}
try { await main(); } catch (error) { console.error(`[restore-drill] FAIL: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; }
