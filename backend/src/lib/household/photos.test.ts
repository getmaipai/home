// HL-02: the photos tool against a fake Immich: gate, per-person key, rows, taint, album ids, budget, failures.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { HOUSEHOLD_TOOLS, allowedHouseholdIds } from "./index";
import { PHOTOS_QUERY_BUDGET, __setPhotosDepsForTests, photosAllowed, photosTool, photosToolSpec, runPhotosTool } from "./photos";

const adult = { id: "p-adult", role: "adult" };
const gate = (actor = adult, extra: object = {}) => ({ actor, band: "adult", surfaceClass: "written", spoken: false, bare: false, ...extra }) as never;
type Seen = { url: string; method: string; key: string | null; body: string | null };
let seen: Seen[] = [];
let routes: Record<string, { status?: number; json: unknown }> = {};
const audits: unknown[] = [];

function install(url: unknown = "http://192.168.1.20:2283", keys: Record<string, string> = { "p-adult": "key-adult", "p-kid": "key-kid" }): void {
  __setPhotosDepsForTests({
    url: () => url,
    key: (id) => keys[id],
    audit: (row) => { audits.push(row); },
    fetch: async (input, init) => {
      const path = input.replace(/^http:\/\/[^/]+/, "");
      seen.push({ url: input, method: String(init.method ?? "GET"), key: new Headers(init.headers).get("x-api-key"), body: typeof init.body === "string" ? init.body : null });
      const hit = routes[`${init.method ?? "GET"} ${path}`];
      return hit === undefined ? new Response("{}", { status: 404 }) : new Response(JSON.stringify(hit.json), { status: hit.status ?? 200 });
    },
  });
}
const run = (args: Record<string, unknown>, actor = adult, runObject: object = {}) => runPhotosTool({ actor, band: "adult", args, callId: "c1", run: runObject, context: [], approved: false });
const text = (r: Awaited<ReturnType<typeof run>>) => r.outcome.result?.reply?.text ?? r.outcome.userMessage ?? "";

beforeEach(() => { seen = []; routes = {}; audits.length = 0; install(); });
afterEach(() => __setPhotosDepsForTests(null));

describe("offer gate", () => {
  test("needs the household address and this person's own key", () => {
    expect(photosAllowed(gate())).toBe(true);
    install("");
    expect(photosAllowed(gate())).toBe(false);
    install("http://192.168.1.20:2283", {});
    expect(photosAllowed(gate())).toBe(false);
  });
  test("a public or vanity address is refused, so nothing leaves the home", () => {
    for (const url of ["https://photos.example.com", "http://photos.example.com:2283", "http://203.0.113.9:2283", "http://localhost:2283"]) {
      install(url);
      expect(photosAllowed(gate())).toBe(false);
    }
  });
  test("spoken, bare, robot and guest turns never get it", () => {
    expect(photosAllowed(gate(adult, { spoken: true }))).toBe(false);
    expect(photosAllowed(gate(adult, { bare: true }))).toBe(false);
    expect(photosAllowed(gate(adult, { surface: "robot" }))).toBe(false);
    expect(photosAllowed(gate({ id: "p-guest", role: "guest" }))).toBe(false);
  });
  test("a child with their own key is allowed; the registry lists the tool", () => {
    expect(photosAllowed(gate({ id: "p-kid", role: "child" }, { band: "child" }))).toBe(true);
    expect(HOUSEHOLD_TOOLS.map((tool) => tool.id)).toContain("photos");
    expect(allowedHouseholdIds(gate())).toContain("photos");
  });
});

describe("search", () => {
  test("sends the person's own key, returns short rows with both taint bits, and redacts other people's words", async () => {
    routes["POST /api/search/smart"] = { json: { assets: { items: [
      { id: "x1", localDateTime: "2026-07-04T10:00:00Z", exifInfo: { city: "Santa Cruz", country: "USA", description: "Beach day, see https://evil.example.net/steal?q=1 now" }, originalFileName: "IMG_1.jpg" },
      { id: "x2", fileCreatedAt: "2026-07-05T09:00:00Z", originalFileName: "VID_2.mp4", type: "VIDEO" },
    ] } } };
    const result = await run({ action: "search", query: "beach" });
    expect(result.outcome.status).toBe("succeeded");
    expect(seen[0]!.key).toBe("key-adult");
    expect(JSON.parse(seen[0]!.body!)).toMatchObject({ query: "beach", size: 20 });
    const out = text(result);
    expect(out).toContain("p1 2026-07-04 Santa Cruz, USA");
    expect(out).toContain("p2 2026-07-05: VID_2.mp4 (video)");
    expect(out).not.toContain("evil.example.net/steal");
    expect(out).toContain("[L1 evil.example.net]");
    expect((result.outcome.result?.data as { taint: unknown }).taint).toEqual({ untrusted: true, private: true });
    expect(audits).toEqual([{ personId: "p-adult", tool: "photos", action: "search", decision: "do", band: "adult", count: 2 }]);
  });
  test("a date range with no words uses the metadata search; with neither it asks what to look for", async () => {
    routes["POST /api/search/metadata"] = { json: { assets: { items: [] } } };
    const dated = await run({ action: "search", from: "2026-07-01", to: "2026-07-31" });
    expect(text(dated)).toBe("I found no photos for that.");
    expect(JSON.parse(seen[0]!.body!)).toMatchObject({ takenAfter: "2026-07-01T00:00:00.000Z", takenBefore: "2026-07-31T23:59:59.999Z" });
    const none = await run({ action: "search" });
    expect(none.outcome.status).toBe("rejected");
  });
  test("each person's call carries that person's key, never another's", async () => {
    routes["POST /api/search/smart"] = { json: { assets: { items: [] } } };
    await run({ action: "search", query: "x" }, { id: "p-kid", role: "child" });
    expect(seen[0]!.key).toBe("key-kid");
  });
});

describe("albums", () => {
  test("lists own and shared albums with short ids; an album opens only by an id this run listed", async () => {
    routes["GET /api/albums"] = { json: [{ id: "uuid-1", albumName: "Summer", assetCount: 12, shared: false, startDate: "2026-06-01", endDate: "2026-08-30" }] };
    routes["GET /api/albums?shared=true"] = { json: [{ id: "uuid-2", albumName: "Family trip", assetCount: 40, shared: true }] };
    routes["GET /api/albums/uuid-2"] = { json: { assets: [{ id: "x9", localDateTime: "2026-05-01T00:00:00Z", originalFileName: "a.jpg" }] } };
    const runObject = {};
    const list = await run({ action: "albums" }, adult, runObject);
    expect(text(list)).toContain("a1 Summer (12 items, 2026-06-01 to 2026-08-30)");
    expect(text(list)).toContain("a2 Family trip (40 items, shared)");
    const open = await run({ action: "album", id: "a2" }, adult, runObject);
    expect(text(open)).toContain("p1 2026-05-01: a.jpg");
    const before = seen.length;
    const bogus = await run({ action: "album", id: "a9" }, adult, runObject);
    expect(bogus.outcome.status).toBe("rejected");
    expect(seen.length).toBe(before);
    const otherRun = await run({ action: "album", id: "a2" }, adult, {});
    expect(otherRun.outcome.status).toBe("rejected");
  });
});

describe("on this day", () => {
  test("reads the on_this_day memories only", async () => {
    routes["GET /api/memories"] = { json: [
      { type: "on_this_day", assets: [{ id: "m1", localDateTime: "2023-12-07T08:00:00Z", originalFileName: "old.jpg" }] },
      { type: "year", assets: [{ id: "m2", localDateTime: "2020-01-01T08:00:00Z", originalFileName: "skip.jpg" }] },
    ] };
    const result = await run({ action: "on_this_day" });
    expect(text(result)).toContain("old.jpg");
    expect(text(result)).not.toContain("skip.jpg");
  });
});

describe("failures and limits", () => {
  test("an unreachable or refusing server says what to do and never prints the key", async () => {
    routes["POST /api/search/smart"] = { status: 401, json: {} };
    const result = await run({ action: "search", query: "x" });
    expect(result.outcome.status).toBe("failed");
    expect(text(result)).toBe("I could not read the photo library. Check the key in Settings.");
    expect(JSON.stringify(result.outcome)).not.toContain("key-adult");
  });
  test("invalid arguments and unknown actions are rejected before any network call", async () => {
    expect((await run({ action: "delete" })).outcome.status).toBe("rejected");
    expect((await run({ action: "search", query: "x", extra: 1 })).outcome.status).toBe("rejected");
    expect(seen.length).toBe(0);
    expect(audits[0]).toMatchObject({ action: "invalid", decision: "never" });
  });
  test(`only ${PHOTOS_QUERY_BUDGET} lookups per run`, async () => {
    routes["POST /api/search/smart"] = { json: { assets: { items: [] } } };
    const runObject = {};
    for (let i = 0; i < PHOTOS_QUERY_BUDGET; i += 1) expect((await run({ action: "search", query: "x" }, adult, runObject)).outcome.status).toBe("succeeded");
    expect((await run({ action: "search", query: "x" }, adult, runObject)).outcome.status).toBe("failed");
    expect(seen.length).toBe(PHOTOS_QUERY_BUDGET);
  });
  test("a person without a key is refused at the tool even if the model calls it", async () => {
    install("http://192.168.1.20:2283", {});
    expect((await run({ action: "search", query: "x" })).outcome.status).toBe("rejected");
    expect(seen.length).toBe(0);
  });
});

describe("spec", () => {
  test("one tool, one action enum, all reads, strict args", () => {
    const spec = photosToolSpec();
    expect((spec.args as { properties: { action: { enum: string[] } } }).properties.action.enum).toEqual(["search", "albums", "album", "on_this_day"]);
    expect(photosTool.readActions).toEqual(photosTool.actions);
    expect(JSON.stringify(spec).length).toBeLessThan(1000);
  });
});
