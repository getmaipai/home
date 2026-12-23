// HL-04: camera_events against a fake Frigate: adult only, LAN address only, no URL or media reaches the model.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { CAMERA_QUERY_BUDGET, __setCameraDepsForTests, cameraEventsAllowed, cameraEventsTool, cameraEventsToolSpec, runCameraEventsTool } from "./cameraEvents";

const NOW = Date.parse("2026-12-07T20:00:00");
let seen: { url: string; method: string }[] = [];
let routes: Record<string, unknown> = {};
let address: unknown = "http://192.168.1.23:5000";
const audits: { decision: string; action: string; count?: number }[] = [];
const gate = (role: string, band: string, extra: object = {}) => ({ actor: { id: "p1", role }, band, surfaceClass: "written", spoken: false, bare: false, ...extra }) as never;
const run = (args: Record<string, unknown>, o: { band?: string; role?: string; run?: object } = {}) =>
  runCameraEventsTool({ actor: { id: "p1", role: o.role ?? "adult" }, band: o.band ?? "adult", args, callId: "c1", run: o.run ?? {}, context: [], approved: false });
const text = (r: Awaited<ReturnType<typeof run>>) => r.outcome.result?.reply?.text ?? r.outcome.userMessage ?? "";

beforeEach(() => {
  seen = []; routes = {}; audits.length = 0; address = "http://192.168.1.23:5000";
  __setCameraDepsForTests({
    url: () => address, now: () => NOW, audit: (row) => { audits.push({ decision: row.decision, action: row.action, ...(row.count === undefined ? {} : { count: row.count }) }); },
    fetch: async (input, init) => { seen.push({ url: input, method: String(init.method ?? "GET") }); const hit = routes[input.replace(/^http:\/\/[^/]+/, "")]; return hit === undefined ? new Response("{}", { status: 404 }) : new Response(JSON.stringify(hit), { status: 200 }); },
  });
});
afterEach(() => __setCameraDepsForTests(null));

describe("offer gate", () => {
  test("only adults get it: teen, child, guest and spoken turns do not", () => {
    expect(cameraEventsAllowed(gate("adult", "adult"))).toBe(true);
    expect(cameraEventsAllowed(gate("owner", "adult"))).toBe(true);
    expect(cameraEventsAllowed(gate("admin", "adult"))).toBe(true);
    expect(cameraEventsAllowed(gate("teen", "teen"))).toBe(false);
    expect(cameraEventsAllowed(gate("child", "child"))).toBe(false);
    expect(cameraEventsAllowed(gate("guest", "adult"))).toBe(false);
    expect(cameraEventsAllowed(gate("adult", "teen"))).toBe(false);
    expect(cameraEventsAllowed(gate("adult", "adult", { spoken: true }))).toBe(false);
  });
  test("an unset, hostname or public address means no tool", () => {
    for (const bad of ["", undefined, "http://frigate.local:5000", "https://cams.example.com", "http://203.0.113.5:5000"]) { address = bad; expect(cameraEventsAllowed(gate("adult", "adult"))).toBe(false); }
  });
  test("a minor who calls it anyway is refused with no network call", async () => {
    const result = await run({ action: "events" }, { role: "teen", band: "teen" });
    expect(result.outcome.status).toBe("rejected");
    expect(seen.length).toBe(0);
    expect(audits[0]).toMatchObject({ decision: "never" });
  });
});

describe("cameras and events", () => {
  test("cameras come from stats, names only", async () => {
    routes["/api/stats"] = { cameras: { front_door: {}, garage: {}, "bad name!": {} }, service: { version: "0.15" } };
    const result = await run({ action: "cameras" });
    expect(text(result)).toBe("front_door (front door)\ngarage (garage)");
  });
  test("events default to the last 24 hours and read as short text rows with no URL", async () => {
    const start = (NOW - 3_600_000) / 1000;
    routes[`/api/events?limit=20&after=${Math.floor((NOW - 86_400_000) / 1000)}&before=${Math.ceil(NOW / 1000)}`] = [
      { id: "1.2-abc", camera: "front_door", label: "person", sub_label: "Marlow", start_time: start, top_score: 0.92, zones: ["porch"], has_snapshot: true, has_clip: true },
      { camera: "garage", label: "car", start_time: start - 600, top_score: 0.8, zones: [] },
    ];
    const result = await run({ action: "events" });
    expect(text(result)).toBe("e1 2026-12-07 19:00 front door: person (Marlow) 92% in porch\ne2 2026-12-07 18:50 garage: car 80%");
    expect(JSON.stringify(result.outcome)).not.toMatch(/192\.168|snapshot|clip|http/i);
    expect((result.outcome.result?.data as { taint: unknown }).taint).toEqual({ untrusted: true, private: true });
    expect(audits.at(-1)).toEqual({ decision: "do", action: "events", count: 2 });
  });
  test("camera, label and range go into the query; names that are not plain names never reach it", async () => {
    routes["/api/events?limit=20&after=1796601600&before=1796688000&cameras=garage&labels=car"] = [];
    const ok = await run({ action: "events", camera: "garage", label: "car", from: "2026-12-07T00:00:00Z", to: "2026-12-08T00:00:00Z" });
    expect(text(ok)).toBe("No events in that time.");
    const bad = await run({ action: "events", camera: "../config" });
    expect(bad.outcome.status).toBe("rejected");
    const worse = await run({ action: "events", label: "person&limit=9999" });
    expect(worse.outcome.status).toBe("rejected");
    expect(seen.length).toBe(1);
  });
  test("a backwards or unreadable time range is refused", async () => {
    expect((await run({ action: "events", from: "tomorrow-ish" })).outcome.status).toBe("rejected");
    expect((await run({ action: "events", from: "2026-12-08", to: "2026-12-01" })).outcome.status).toBe("rejected");
  });
  test("a server that errors, or truncates, is reported without the address", async () => {
    const result = await run({ action: "cameras" });
    expect(result.outcome.status).toBe("failed");
    expect(JSON.stringify(result.outcome)).not.toContain("192.168");
  });
});

describe("limits and spec", () => {
  test(`only ${CAMERA_QUERY_BUDGET} lookups per run`, async () => {
    routes["/api/stats"] = { cameras: { a: {} } };
    const same = {};
    for (let i = 0; i < CAMERA_QUERY_BUDGET; i += 1) expect((await run({ action: "cameras" }, { run: same })).outcome.status).toBe("succeeded");
    expect((await run({ action: "cameras" }, { run: same })).outcome.status).toBe("failed");
  });
  test("read-only actions only, no stream, clip or snapshot action, no write", () => {
    // INTEG-P2: who, describe, search and summary are reads too; search and summary reach the spec only when Frigate has them.
    expect(cameraEventsTool.actions).toEqual(["cameras", "events", "who", "describe", "search", "summary"]);
    expect(cameraEventsTool.readActions).toEqual(cameraEventsTool.actions);
    expect(Object.keys((cameraEventsToolSpec().args as { properties: object }).properties)).toEqual(["action", "camera", "label", "from", "to", "query"]);
    expect(JSON.stringify(cameraEventsToolSpec()).length).toBeLessThan(1200);
  });
  test("invalid arguments are rejected before any call", async () => {
    expect((await run({ action: "stream" })).outcome.status).toBe("rejected");
    expect((await run({ action: "events", extra: 1 })).outcome.status).toBe("rejected");
    expect(seen.length).toBe(0);
  });
});
