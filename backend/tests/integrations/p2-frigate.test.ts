// INTEG-P2 (design 2026-12-22 section 3.1, section 8 F1-F4): Frigate on the setup framework and the camera_events tool, on fakes. Hosts are names like frigate.test.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { frigateDefinition } from "@/lib/connectors/definitions/frigate";
import { __setCameraDepsForTests, cameraEventsAllowed, cameraEventsToolSpec, runCameraEventsTool } from "@/lib/household/cameraEvents";

const NOW = Date.parse("2026-12-07T20:00:00");
let routes: Record<string, unknown> = {};
let features: string[] = ["search", "faces", "plates"];
const fakeFetch = async (input: string | URL | Request): Promise<Response> => {
  const path = String(input).replace(/^https?:\/\/[^/]+/, "").split("?")[0]!;
  const hit = routes[path];
  return hit === undefined ? new Response("{}", { status: 404 }) : new Response(typeof hit === "string" ? hit : JSON.stringify(hit), { status: 200 });
};
const conn = (address: string) => ({ address, token: "viewer-jwt", fetch: fakeFetch as unknown as typeof fetch });
const gate = (role: string, band: string) => ({ actor: { id: "p1", role }, band, surfaceClass: "written", spoken: false, bare: false }) as never;
const run = (args: Record<string, unknown>) => runCameraEventsTool({ actor: { id: "p1", role: "adult" }, band: "adult", args, callId: "c1", run: {}, context: [], approved: false });
const text = (r: Awaited<ReturnType<typeof run>>) => r.outcome.result?.reply?.text ?? r.outcome.userMessage ?? "";

beforeEach(() => {
  features = ["search", "faces", "plates"];
  routes = {
    "/api/version": "0.18.4",
    "/api/profile": { username: "viewer", role: "viewer" },
    "/api/config": { semantic_search: { enabled: true }, face_recognition: { enabled: true }, lpr: { enabled: true }, genai: { enabled: false }, cameras: { front_door: {}, garage: {} } },
  };
  __setCameraDepsForTests({ url: () => "http://frigate.test:8971", allowAnyAddress: true, features: () => features, now: () => NOW, audit: () => {}, fetch: async (input) => fakeFetch(input) });
});
afterEach(() => __setCameraDepsForTests(null));

describe("frigate (P2)", () => {
  test("who answers name and time", async () => {
    const start = (NOW - 3_600_000) / 1000;
    routes["/api/events"] = [
      { camera: "front_door", label: "person", sub_label: "Marlow", start_time: start, top_score: 0.9, zones: ["porch"] },
      { camera: "front_door", label: "person", start_time: start - 900, top_score: 0.8, zones: [] },
    ];
    const result = await run({ action: "who", camera: "front_door" });
    expect(result.outcome.status).toBe("succeeded");
    expect(text(result)).toContain("Marlow");
    expect(text(result)).toContain("2026-12-07 19:00");
    expect(text(result)).toContain("Frigate matched");
    expect(JSON.stringify(result.outcome)).not.toMatch(/frigate\.test|8971|snapshot|clip/i);
  });

  test("search hidden without feature", async () => {
    routes["/api/config"] = { semantic_search: { enabled: false }, face_recognition: { enabled: true }, cameras: { front_door: {} } };
    const tested = await frigateDefinition.test(conn("http://frigate.test:8971"));
    expect(tested.ok).toBe(true);
    expect(tested.features).not.toContain("search");
    expect(tested.features).toContain("faces");
    features = tested.features;
    const spec = cameraEventsToolSpec();
    expect((spec.args as { properties: { action: { enum: string[] } } }).properties.action.enum).not.toContain("search");
    features = ["search"];
    expect((cameraEventsToolSpec().args as { properties: { action: { enum: string[] } } }).properties.action.enum).toContain("search");
    features = [];
    expect((await run({ action: "search", camera: "front_door" })).outcome.status).toBe("rejected");
  });

  test("admin role warns", async () => {
    routes["/api/profile"] = { username: "root", role: "admin" };
    const tested = await frigateDefinition.test(conn("http://frigate.test:8971"));
    expect(tested).toMatchObject({ ok: true, role: "admin", problem: "over_privileged", account: "root", version: "0.18.4" });
    expect(tested.overPrivileged).toContain("viewer");
    routes["/api/profile"] = { username: "viewer", role: "viewer" };
    const calm = await frigateDefinition.test(conn("http://frigate.test:8971"));
    expect(calm).toMatchObject({ ok: true, role: "viewer" });
    expect(calm.overPrivileged).toBeUndefined();
  });

  test("port 5000 warns move", async () => {
    const tested = await frigateDefinition.test(conn("http://frigate.test:5000"));
    expect(tested.ok).toBe(true);
    expect(tested.overPrivileged).toContain("8971");
    const moved = await frigateDefinition.test(conn("http://frigate.test:8971"));
    expect(moved.overPrivileged).toBeUndefined();
  });

  test("teen not offered camera tool", () => {
    expect(cameraEventsAllowed(gate("adult", "adult"))).toBe(true);
    expect(cameraEventsAllowed(gate("owner", "adult"))).toBe(true);
    expect(cameraEventsAllowed(gate("teen", "teen"))).toBe(false);
    expect(cameraEventsAllowed(gate("child", "child"))).toBe(false);
    expect(cameraEventsAllowed(gate("guest", "adult"))).toBe(false);
  });
});

describe("camera features default (P2 follow-up)", () => {
  test("with no features seam, Test's features are cached and gate search and summary", async () => {
    const { refreshCameraFeatures, __resetCameraFeaturesForTests } = await import("@/lib/household/cameraEvents");
    __resetCameraFeaturesForTests();
    __setCameraDepsForTests({ url: () => "http://frigate.test:8971", allowAnyAddress: true, audit: () => {} });
    let calls = 0; const seen: string[] = [];
    const test = async (conn: { address: string; token: string }) => { calls++; seen.push(conn.address); return { ok: true, role: "viewer", features: ["search"] }; };
    expect(await refreshCameraFeatures(test)).toEqual(["search"]);
    expect(seen[0]).toBe("http://frigate.test:8971");
    expect(calls).toBe(1);
  });
});
