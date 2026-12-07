// HL-08: the printer tool against a fake Paddy: reads for anyone linked, adult-only writes, asks before start and stop, journaled pause and resume.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { PRINTER_QUERY_BUDGET, __setPrinterDepsForTests, printerAllowed, printerTool, printerToolSpec, runPrinterTool } from "./printer";
import { householdRunnersFor } from "./undo";

type Seen = { url: string; method: string; headers: Headers; body: string | null };
let seen: Seen[] = [];
let routes: Record<string, { status?: number; json: unknown }> = {};
let settings: Record<string, unknown> = {};
let people: Record<string, Record<string, string>> = {};
const audits: { decision: string; action: string }[] = [];
const journaled: { actionId: string; tool: string; restore: unknown }[] = [];
const fakeFetch = async (input: string, init: RequestInit): Promise<Response> => {
  const method = String(init.method ?? "GET");
  seen.push({ url: input, method, headers: new Headers(init.headers), body: typeof init.body === "string" ? init.body : null });
  const hit = routes[`${method} ${input.replace(/^http:\/\/[^/]+/, "")}`];
  return hit === undefined ? new Response("{}", { status: 404 }) : new Response(JSON.stringify(hit.json), { status: hit.status ?? 200 });
};
const gate = (id = "p1", extra: object = {}) => ({ actor: { id, role: "adult" }, band: "adult", surfaceClass: "written", spoken: false, bare: false, ...extra }) as never;
const run = (args: Record<string, unknown>, o: { id?: string; band?: string; callId?: string; run?: object } = {}) =>
  runPrinterTool({ actor: { id: o.id ?? "p1", role: o.band === "teen" ? "teen" : "adult" }, band: o.band ?? "adult", args, callId: o.callId ?? "c1", run: o.run ?? {}, context: [], approved: false });
const text = (r: Awaited<ReturnType<typeof run>>) => r.outcome.result?.reply?.text ?? r.outcome.userMessage ?? "";

beforeEach(() => {
  seen = []; routes = {}; audits.length = 0; journaled.length = 0;
  settings = { "household.paddy.url": "http://192.168.1.25:8080" };
  people = { p1: { "person.paddy.token": "tok-p1" }, teen: { "person.paddy.token": "tok-teen" } };
  __setPrinterDepsForTests({
    fetch: fakeFetch, setting: (key) => settings[key], personSetting: (id, key) => people[id]?.[key],
    audit: (row) => { audits.push({ decision: row.decision, action: row.action }); },
    journal: (async (i: { actionId: string; tool: string }, snap: () => Promise<unknown>, apply: () => Promise<{ result: unknown; restore: unknown }>) => { await snap(); const done = await apply(); journaled.push({ actionId: i.actionId, tool: i.tool, restore: done.restore }); return { result: done.result, entryId: "j1" }; }) as never,
  });
  routes["GET /api/library"] = { json: [{ name: "Cubes.gcode.3mf", plates: [{}, {}] }, { name: "Vase.3mf", plates: [{}] }, { name: "Bad.3mf", error: "x" }] };
});
afterEach(() => __setPrinterDepsForTests(null));

describe("offer gate", () => {
  test("needs Paddy's address and this person's own token", () => {
    expect(printerAllowed(gate())).toBe(true);
    expect(printerAllowed(gate("nobody"))).toBe(false);
    settings["household.paddy.url"] = "https://paddy.example.com";
    expect(printerAllowed(gate())).toBe(false);
    settings["household.paddy.url"] = "http://192.168.1.25:8080";
    expect(printerAllowed(gate("p1", { spoken: true }))).toBe(false);
  });
});

describe("reads", () => {
  test("status reads the person's own token and says it in a sentence", async () => {
    routes["GET /api/state"] = { json: { online: true, phase: "printing", job: "Cubes.gcode.3mf", percent: 42, minutes: 75, layer: 10, layers: 100 } };
    const result = await run({ action: "status" });
    expect(text(result)).toBe("The printer is printing, printing Cubes.gcode.3mf, 42% done, about 75 minutes left, layer 10 of 100.");
    expect(seen[0]!.headers.get("authorization")).toBe("Bearer tok-p1");
    expect((result.outcome.result?.data as { taint: unknown }).taint).toEqual({ untrusted: true, private: true });
  });
  test("a teen can read the status, and uses their own token", async () => {
    routes["GET /api/state"] = { json: { phase: "idle" } };
    expect(text(await run({ action: "status" }, { id: "teen", band: "teen" }))).toBe("The printer is idle.");
    expect(seen[0]!.headers.get("authorization")).toBe("Bearer tok-teen");
  });
  test("queue and library give short rows; the library marks unreadable files", async () => {
    routes["GET /api/queue"] = { json: [{ id: "a", req: { name: "Vase.3mf" }, addedBy: "marlow", startAt: 1796680000 }] };
    expect(text(await run({ action: "queue" }))).toContain("q1 Vase.3mf (added by marlow), starts 2026-12-07");
    expect(text(await run({ action: "library" }))).toBe("l1 Cubes.gcode.3mf (2 plates)\nl2 Vase.3mf\nl3 Bad.3mf (cannot be read)");
  });
  test("Paddy refusing the token is reported without the token", async () => {
    routes["GET /api/state"] = { status: 401, json: {} };
    const result = await run({ action: "status" });
    expect(text(result)).toBe("Paddy did not accept your token for that. Check it in Settings.");
    expect(JSON.stringify(result.outcome)).not.toContain("tok-p1");
  });
});

describe("start and stop ask first", () => {
  test("start parks with the file name, then checks and starts once on yes, and says it cannot be undone", async () => {
    routes["POST /api/print/check"] = { json: {} };
    routes["POST /api/print/start"] = { json: {} };
    const runObject = {};
    await run({ action: "library" }, { run: runObject });
    const args = { action: "start", id: "l1", plate: 2 };
    const first = await run(args, { run: runObject });
    expect(first.parked?.prompt).toBe("Start printing Cubes.gcode.3mf on plate 2? Make sure the plate is clear first. A print cannot be undone.");
    expect(seen.some((call) => call.method === "POST")).toBe(false);
    expect(audits.at(-1)).toEqual({ decision: "ask", action: "start" });
    const yes = await run(args, { callId: "resumed:c1" });
    expect(yes.outcome.status).toBe("succeeded");
    const posts = seen.filter((call) => call.method === "POST");
    expect(posts.map((call) => call.url.replace(/^http:\/\/[^/]+/, ""))).toEqual(["/api/print/check", "/api/print/start"]);
    expect(JSON.parse(posts[1]!.body!)).toEqual({ source: "library", name: "Cubes.gcode.3mf", plate: 2 });
    expect(posts[1]!.headers.get("x-paddy")).toBe("1");
    expect(journaled).toEqual([{ actionId: "printer.start", tool: "print_start", restore: null }]);
    expect(text(yes)).toContain("cannot be undone");
    expect((await run(args, { callId: "resumed:c2" })).outcome.status).toBe("rejected");
  });
  test("a file id this run never listed starts nothing", async () => {
    expect((await run({ action: "start", id: "l1" })).outcome.status).toBe("rejected");
    expect((await run({ action: "start", id: "l1" }, { run: {} })).parked).toBeUndefined();
    expect(seen.filter((call) => call.method === "POST").length).toBe(0);
  });
  test("a refused check starts nothing and says so", async () => {
    routes["POST /api/print/check"] = { status: 409, json: {} };
    const runObject = {};
    await run({ action: "library" }, { run: runObject });
    const args = { action: "start", id: "l2" };
    await run(args, { run: runObject });
    const result = await run(args, { callId: "resumed:z" });
    expect(result.outcome.status).toBe("failed");
    expect(text(result)).toBe("Paddy would not start that print. Nothing was started.");
    expect(seen.some((call) => call.url.endsWith("/api/print/start"))).toBe(false);
  });
  test("stop asks, then sends the stop command", async () => {
    routes["POST /api/cmd"] = { json: {} };
    const first = await run({ action: "stop" });
    expect(first.parked?.prompt).toBe("Stop the print that is running? A stopped print cannot be continued.");
    const yes = await run({ action: "stop" }, { callId: "resumed:s" });
    expect(text(yes)).toBe("Stopped the print.");
    expect(JSON.parse(seen.find((call) => call.method === "POST")!.body!)).toEqual({ action: "stop" });
    expect(journaled[0]).toMatchObject({ actionId: "printer.stop", restore: null });
  });
});

describe("pause and resume", () => {
  test("run directly, are journaled with the opposite as the undo, and need an adult", async () => {
    routes["POST /api/cmd"] = { json: {} };
    const paused = await run({ action: "pause" });
    expect(text(paused)).toContain("Paused the print");
    expect(journaled[0]).toEqual({ actionId: "printer.pause", tool: "printer_cmd", restore: { kind: "paddy_cmd", action: "resume" } });
    await run({ action: "resume" });
    expect(journaled[1]!.restore).toEqual({ kind: "paddy_cmd", action: "pause" });
    const teen = await run({ action: "pause" }, { id: "teen", band: "teen" });
    expect(teen.outcome.status).toBe("rejected");
    expect(seen.filter((call) => call.method === "POST").length).toBe(2);
  });
  test("the undo runner sends only pause or resume, with the person's own token", async () => {
    const sent: { body: string | null; auth: string | null }[] = [];
    const runners = householdRunnersFor({ id: "p1" }, { fetch: async (_url, init) => { sent.push({ body: typeof init.body === "string" ? init.body : null, auth: new Headers(init.headers).get("authorization") }); return new Response("{}", { status: 200 }); } });
    await expect(runners.paddy_cmd!({ kind: "paddy_cmd", action: "stop" }, null)).rejects.toThrow("cannot be undone");
    await expect(runners.paddy_cmd!({ kind: "paddy_cmd", action: "resume" }, null)).rejects.toThrow("not linked");
    expect(sent.length).toBe(0);
  });
});

describe("limits and spec", () => {
  test(`only ${PRINTER_QUERY_BUDGET} lookups per run`, async () => {
    routes["GET /api/state"] = { json: { phase: "idle" } };
    const same = {};
    for (let i = 0; i < PRINTER_QUERY_BUDGET; i += 1) expect((await run({ action: "status" }, { run: same })).outcome.status).toBe("succeeded");
    expect((await run({ action: "status" }, { run: same })).outcome.status).toBe("failed");
  });
  test("seven actions: three reads, four writes; strict arguments", async () => {
    expect(printerTool.actions).toEqual(["status", "queue", "library", "start", "pause", "resume", "stop"]);
    expect(printerTool.readActions).toEqual(["status", "queue", "library"]);
    expect(Object.keys((printerToolSpec().args as { properties: object }).properties)).toEqual(["action", "id", "plate"]);
    expect(JSON.stringify(printerToolSpec()).length).toBeLessThan(1000);
    expect((await run({ action: "heat", value: 300 })).outcome.status).toBe("rejected");
    expect((await run({ action: "start", id: "l1", name: "../../x" })).outcome.status).toBe("rejected");
  });
});
