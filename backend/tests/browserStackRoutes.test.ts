// HOME-BROWSER-01: /api/browser/stack/*, the forwarder for the shared Hosted browser page. The Stack is a scripted fetch.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { __setChoicesFetchForTests } from "@/lib/stackChoicesForward";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

let calls: Array<{ method: string; path: string; search?: string; body: unknown }> = [];
let down = false;
let refuse: { status: number; error: string; code: string } | null = null;

beforeEach(() => {
  resetDb(); calls = []; down = false; refuse = null;
  __setChoicesFetchForTests((async (input: string | URL | Request, init?: RequestInit) => {
    if (down) throw new Error("refused");
    const url = new URL(String(input)); const method = init?.method ?? "GET";
    calls.push({ method, path: url.pathname, search: url.search, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    if (refuse) return Response.json({ error: refuse.error, code: refuse.code }, { status: refuse.status });
    if (method === "GET" && url.pathname === "/stack/v1/egress/routes") return Response.json({ routes: [{ id: "route_a1", name: "vpn-1", kind: "http", url: "http://192.0.2.1:8118", has_login: true, exit_hint: "Netherlands", paused: false, state: "up" }, { id: "route_b2", name: "vpn-3", kind: "http", url: "http://192.0.2.3:8118", has_login: false, exit_hint: "", paused: true, state: "unknown" }] });
    if (method === "GET" && url.pathname === "/stack/v1/egress/resolve") return Response.json({ route: "vpn-1", rule: "default", state: "up" });
    if (method === "GET") return Response.json({ sessions: [{ id: "person-abcd1234", state: "ready", controller: "agent", confirm: "none", resting_hosts: [], address: "about:blank", held: null }] });
    return Response.json({ id: "person-abcd1234", state: "ready", controller: "person", confirm: "none", resting_hosts: [], address: "about:blank", held: null }, { status: method === "POST" && url.pathname.endsWith("/sessions") ? 201 : 200 });
  }) as never);
});
afterEach(() => { __setChoicesFetchForTests(null); });

async function admin() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  return { client, actor: db.select().from(people).where(eq(people.displayName, "Sage")).get()! };
}
const demote = (id: string, role: "adult" | "teen" | "child") => { db.update(people).set({ role }).where(eq(people.id, id)).run(); invalidateSessionCacheForPerson(id); };
const BASE = "/api/browser/stack/sessions";

describe("who may ask", () => {
  test("signed out is 401, a plain adult is 403, and nothing reaches the Stack either way", async () => {
    const { client, actor } = await admin();
    expect((await new TestClient().get(BASE)).status).toBe(401);
    demote(actor.id, "adult");
    for (const call of [() => client.post(BASE, { id: "person-abcd1234" }), () => client.delete(`${BASE}/person-abcd1234`), () => client.post(`${BASE}/person-abcd1234/approve`, {})]) expect((await call()).status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  test("a teen and a child are refused too, and nothing reaches the Stack", async () => {
    const { client, actor } = await admin();
    for (const role of ["teen", "child"] as const) {
      demote(actor.id, role);
      expect((await client.get(BASE)).status).toBe(403);
      expect((await client.post(BASE, { id: "person-abcd1234" })).status).toBe(403);
    }
    expect(calls).toHaveLength(0);
  });
});

describe("address suggestions", () => {
  test("suggest passes the typed text to the Stack and its answer back, for an owner or admin only", async () => {
    const { client, actor } = await admin();
    const res = await client.get(`${BASE}/person-abcd1234/suggest?q=${encodeURIComponent("wiki pedia")}`);
    expect(res.status).toBe(200);
    expect(calls.at(-1)).toMatchObject({ method: "GET", path: "/stack/v1/browser/sessions/person-abcd1234/suggest" });
    demote(actor.id, "adult");
    const before = calls.length;
    expect((await client.get(`${BASE}/person-abcd1234/suggest?q=a`)).status).toBe(403);
    expect(calls).toHaveLength(before);
  });

  test("with no session yet (a blank new tab) the typed text still reaches the Stack's session-less suggest route", async () => {
    const { client } = await admin();
    const res = await client.get(`${BASE}/suggest?q=${encodeURIComponent("you")}`);
    expect(res.status).toBe(200);
    expect(calls.at(-1)).toMatchObject({ method: "GET", path: "/stack/v1/browser/sessions/suggest" });
  });

  test("with no session yet, the saved sign-in being set up is passed on so its visited pages can be listed", async () => {
    const { client } = await admin();
    const res = await client.get(`${BASE}/suggest?q=${encodeURIComponent("rec")}&profile=${encodeURIComponent("home accounts")}`);
    expect(res.status).toBe(200);
    expect(calls.at(-1)).toMatchObject({ path: "/stack/v1/browser/sessions/suggest" });
    expect(new URLSearchParams(String(calls.at(-1)?.search)).get("profile")).toBe("home accounts");
    expect(new URLSearchParams(String(calls.at(-1)?.search)).get("q")).toBe("rec");
  });
});

describe("forwarding", () => {
  test("list passes the Stack's answer through and writes no audit line", async () => {
    const { client } = await admin();
    const lines: string[] = []; const original = console.log; console.log = (...a: unknown[]) => { lines.push(a.join(" ")); };
    try {
      const response = await client.get(BASE);
      expect(response.status).toBe(200);
      expect(((await response.json()) as { sessions: unknown[] }).sessions).toHaveLength(1);
    } finally { console.log = original; }
    expect(calls[0]).toMatchObject({ method: "GET", path: "/stack/v1/browser/sessions" });
    expect(lines.some((line) => line.includes("[hosted-browser]"))).toBe(false);
  });

  test("connections lists the Stack's routes (no address, no login) and the default for a browser session", async () => {
    const { client } = await admin();
    const response = await client.get("/api/browser/stack/connections");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ default: { route: "vpn-1", state: "up" }, routes: [{ name: "vpn-1", exit_hint: "Netherlands", state: "up", paused: false }, { name: "vpn-3", exit_hint: "", state: "unknown", paused: true }] });
    expect(calls.map((call) => call.path)).toEqual(["/stack/v1/egress/routes", "/stack/v1/egress/resolve"]);
  });

  test("create forces driver person, drops nothing the page may set, and refuses fields it may not", async () => {
    const { client } = await admin();
    const lines: string[] = []; const original = console.log; console.log = (...a: unknown[]) => { lines.push(a.join(" ")); };
    try {
      expect((await client.post(BASE, { id: "person-abcd1234", driver: "agent" })).status).toBe(400);
      expect(calls).toHaveLength(0);
      const response = await client.post(BASE, { id: "person-abcd1234", confirm: "all-actions" });
      expect(response.status).toBe(201);
    } finally { console.log = original; }
    expect(calls[0]).toMatchObject({ method: "POST", path: "/stack/v1/browser/sessions", body: { id: "person-abcd1234", confirm: "all-actions", driver: "person" } });
    const audit = lines.find((line) => line.includes("[hosted-browser]")) ?? "";
    expect(audit).toContain("create");
    expect(audit).not.toContain("example.com");
  });

  test("handoff, resume, approve, refuse and close each go to the matching Stack route", async () => {
    const { client } = await admin();
    await client.post(`${BASE}/person-abcd1234/handoff`, { reason: "A person took over." });
    await client.post(`${BASE}/person-abcd1234/resume`, {});
    await client.post(`${BASE}/person-abcd1234/approve`, {});
    await client.post(`${BASE}/person-abcd1234/refuse`, {});
    await client.delete(`${BASE}/person-abcd1234`);
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      "POST /stack/v1/browser/sessions/person-abcd1234/handoff", "POST /stack/v1/browser/sessions/person-abcd1234/resume",
      "POST /stack/v1/browser/sessions/person-abcd1234/approve", "POST /stack/v1/browser/sessions/person-abcd1234/refuse",
      "DELETE /stack/v1/browser/sessions/person-abcd1234",
    ]);
  });

  test("the Stack's sentence and status come back as they are, and an unreachable Stack is 503", async () => {
    const { client } = await admin();
    refuse = { status: 503, error: "The hosted browser is switched off. Turn it on in Settings, Browser.", code: "bad_request" };
    const off = await client.post(BASE, { id: "person-abcd1234" });
    expect(off.status).toBe(503);
    expect(((await off.json()) as { error: string }).error).toContain("switched off");
    refuse = { status: 409, error: "A person is using this session. Wait until they hand it back.", code: "person_in_control" };
    expect((await client.post(`${BASE}/person-abcd1234/resume`, {})).status).toBe(409);
    refuse = null; down = true;
    expect((await client.get(BASE)).status).toBe(503);
  });

  test("a malformed session id never reaches the Stack", async () => {
    const { client } = await admin();
    expect((await client.delete(`${BASE}/..%2Fadmin`)).status).toBeGreaterThanOrEqual(400);
    expect(calls).toHaveLength(0);
  });
});

describe("picture report (BROWSER-18)", () => {
  const report = { mode: "video", fps: 24.5, arrived: 120, gapP95Ms: 60, gapMaxMs: 210, lateP95Ms: 30, lateMaxMs: 90, dropped: 3, lost: 1, keyAsks: 1, drawMeanMs: 6.2, decoderQueue: 2, codec: "avc1.64001e", hardwareHint: true, visible: true, devicePixelRatio: 2, canvasWidth: 2000, canvasHeight: 1250, paneWidth: 1000, paneHeight: 625, sound: "on", connection: "4g", downlinkMbps: 10, rttMs: 50 };
  test("an adult admin's report is kept without any address, a stranger's and a bad one are refused, and nothing reaches the Stack", async () => {
    const { browserTelemetry } = await import("@/routes/browserStack");
    const { client, actor } = await admin();
    const before = browserTelemetry.recent().length;
    expect((await new TestClient().post("/api/browser/stack/telemetry", report)).status).toBe(401);
    expect((await client.post("/api/browser/stack/telemetry", { ...report, mode: "x" })).status).toBe(400);
    const res = await client.post("/api/browser/stack/telemetry", { ...report, url: "https://example.com/private" });
    expect(res.status).toBe(200);
    const kept = browserTelemetry.recent();
    expect(kept.length).toBe(before + 1);
    expect(JSON.stringify(kept[kept.length - 1])).not.toContain("example.com");
    demote(actor.id, "adult");
    expect((await client.post("/api/browser/stack/telemetry", report)).status).toBe(403);
    expect(calls).toHaveLength(0);
  });
});
