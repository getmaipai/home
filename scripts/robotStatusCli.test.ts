// ROBOT-HIST-01: the robot-status and robot-history commands, run for real against a stand-in hub.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const script = join(import.meta.dir, "robot-status.sh");
const dir = mkdtempSync(join(tmpdir(), "robot-status-cli-"));
const keyFile = join(dir, "diag-key");
const SECRET = "test-diagnose-key";
const seen: string[] = [];
const rivet = {
  device_id: "device-1", name: "Rivet", online: false, last_seen: "2026-12-22T10:00:00.000Z", offline_since: "2026-12-22T10:02:30.000Z",
  reason_hint: "The last reading was low battery (6.6 volts, 12%), so it most likely ran out of power. Plug it in and switch it on.",
  power: { state: "low", volts: 6.6, low: true, battery_level: 0.12 }, health: { state: "ok", note: null }, activity: "awake", agent_version: "0.60.0", firmware_version: null,
};
let server: ReturnType<typeof Bun.serve>;

beforeAll(() => {
  writeFileSync(keyFile, `${SECRET}\n`, { mode: 0o600 });
  server = Bun.serve({ port: 0, fetch(request) {
    const url = new URL(request.url);
    seen.push(url.pathname + url.search);
    if (request.headers.get("authorization") !== `Bearer ${SECRET}`) return Response.json({ error: "Unauthorized" }, { status: 401 });
    // The robot's program on a computer still checks in, but the robot itself dropped off earlier.
    const sprout = { ...rivet, device_id: "device-3", name: "Sprout", last_seen: new Date().toISOString(), offline_since: "2026-12-22T09:00:00.000Z",
      reason_hint: "Its program is still reporting, but says the robot itself is not connected. Check that the robot is switched on and on the same network.",
      power: { state: null, volts: null, low: null, battery_level: null }, health: { state: null, note: null }, activity: null };
    if (url.pathname === "/api/operator/diagnose/robots") return Response.json({ robots: [rivet, sprout] });
    if (url.pathname === "/api/operator/diagnose/robots/sprout/status") return Response.json(sprout);
    if (url.pathname === "/api/operator/diagnose/robots/rivet/status") return Response.json(rivet);
    if (url.pathname === "/api/operator/diagnose/robots/rivet/history") {
      return Response.json({ device_id: "device-1", name: "Rivet", keep_days: 30, entries: [{ at: "2026-12-22T10:02:30.000Z", kind: "offline", online: false, power: rivet.power, health: rivet.health, activity: "awake", agent_version: "0.60.0", firmware_version: null }] });
    }
    // ROBOT-PULSE-01: a robot that sends a pulse.
    const bramble = { ...rivet, name: "Bramble", offline_reason: "lost_wifi", posture: "on_side", docked: false, signal: "weak" };
    if (url.pathname === "/api/operator/diagnose/robots/bramble/status") return Response.json(bramble);
    if (url.pathname === "/api/operator/diagnose/robots/bramble/history") {
      return Response.json({ device_id: "device-2", name: "Bramble", keep_days: 30,
        entries: [{ ...bramble, at: "2026-12-22T10:02:30.000Z", kind: "offline", reason: "lost_wifi" }],
        ...(url.searchParams.get("days") === "1" ? { days: [{ day: "2026-12-21", min_battery: 0.4, max_battery: 0.8, online_minutes: 90, incidents: 2 }] } : {}) });
    }
    return Response.json({ error: "That robot could not be found. Use its name as Settings shows it, or its device id." }, { status: 404 });
  } });
});
afterAll(() => { server.stop(true); rmSync(dir, { recursive: true, force: true }); });

// Async on purpose: the stand-in hub lives in this process, so a blocking spawn would never get its answer.
async function run(args: string[], env: Record<string, string> = {}, command: string[] = ["bash", script]): Promise<{ code: number; out: string; err: string }> {
  const child = Bun.spawn([...command, ...args], { stdout: "pipe", stderr: "pipe", env: { ...process.env, MAIPAI_HUB_URL: `http://127.0.0.1:${server.port}`, MAIPAI_DIAG_KEY_FILE: keyFile, ...env } });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { code, out, err };
}

test("robot-status with no name lists every robot", async () => {
  const { code, out } = await run([]);
  expect(code).toBe(0);
  expect(out).toContain("Rivet");
  expect(out).toContain("OFFLINE");
  expect(out).toContain("low battery (6.6 V, 12%)");
});

test("robot-status <name> says last seen, last power and the likely reason, and never prints the key", async () => {
  const { code, out, err } = await run(["rivet"]);
  expect(code).toBe(0);
  expect(out).toContain("Rivet: OFFLINE");
  expect(out).toContain("last seen   2026-12-22");
  expect(out).toContain("likely why  The last reading was low battery");
  expect(out + err).not.toContain(SECRET);
});

test("a robot whose program still reports is shown as not connected, never as seen just now", async () => {
  const list = await run([]);
  const line = list.out.split("\n").find((row) => row.startsWith("Sprout")) ?? "";
  expect(line).toContain("OFFLINE");
  expect(line).toContain("robot not connected since 2026-12-22");
  expect(line).toContain("its program is still reporting");
  expect(line).not.toContain("just now");
  const one = await run(["sprout"]);
  expect(one.out).toContain("robot       not connected since 2026-12-22");
  expect(one.out).toContain("program     still reporting");
  expect(one.out).not.toContain("last seen");
  expect(list.out.split("\n").find((row) => row.startsWith("Rivet"))).toContain("last seen 2026-12-22");
});

test("robot-history turns --since 24h into a time and prints the rows", async () => {
  const { code, out } = await run(["--history", "rivet", "--since", "24h", "--limit", "5"]);
  expect(code).toBe(0);
  expect(out).toContain("Rivet: 1 stored rows (kept 30 days)");
  expect(out).toContain("offline");
  const asked = seen.at(-1)!;
  expect(asked).toMatch(/history\?since=\d{4}-\d{2}-\d{2}T\d{2}%3A\d{2}%3A\d{2}Z&limit=5$/);
});

test("installed under the name robot-history it needs no flag", async () => {
  const bin = join(dir, "bin");
  expect((await run(["--install"], { MAIPAI_BIN_DIR: bin })).code).toBe(0);
  expect(existsSync(join(bin, "robot-status"))).toBe(true);
  const result = await run(["rivet", "--json"], {}, [join(bin, "robot-history")]);
  expect(JSON.parse(result.out).keep_days).toBe(30);
});

test("every failure says what went wrong and what to do", async () => {
  const missing = await run(["rivet"], { MAIPAI_DIAG_KEY_FILE: join(dir, "nope") });
  expect(missing.code).toBe(2);
  expect(missing.err).toContain("No diagnostics key at");
  writeFileSync(join(dir, "old-key"), "expired\n");
  expect((await run(["rivet"], { MAIPAI_DIAG_KEY_FILE: join(dir, "old-key") })).err).toContain("The hub refused the diagnostics key");
  expect((await run(["nobody"])).err).toContain("That robot could not be found");
  expect((await run(["rivet"], { MAIPAI_HUB_URL: "http://127.0.0.1:9" })).err).toContain("did not answer");
  expect((await run(["--history"])).err).toContain("Name the robot");
});

test("a robot that sends a pulse shows how it sits, why it went offline, and its daily rollups with --days", async () => {
  const status = await run(["bramble"]);
  expect(status.out).toContain("position    LYING ON ITS SIDE, off its dock, weak Wi-Fi");
  const history = await run(["--history", "bramble", "--days"]);
  expect(history.code).toBe(0);
  expect(seen.at(-1)).toContain("days=1");
  expect(history.out).toContain("[LYING ON ITS SIDE, off its dock, weak Wi-Fi; why: lost wifi]");
  expect(history.out).toContain("2026-12-21  online   1.5 h  battery 40% to 80%  incidents 2");
  expect((await run(["--history", "rivet"])).out).not.toContain("daily rollups");
});
