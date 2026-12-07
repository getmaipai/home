// HL-07: the places tool with a fake OpenStreetMap: off by default, teens and adults only, closed category list, pacing, privacy row.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "../../../tests/reset-db";
import { privacyConnections } from "@/lib/privacy";
import { setHouseholdSettingValue } from "@/lib/settings";
import { RateLimited } from "@/lib/outbound";
import { PLACE_CATEGORIES, PLACES_QUERY_BUDGET, __setPlacesDepsForTests, placesAllowed, placesTool, placesToolSpec, runPlacesTool } from "./places";

let urls: string[] = [];
let answers: { match: RegExp; body: unknown; ok?: boolean; throws?: Error }[] = [];
let on = true;
const audits: { decision: string; action: string }[] = [];
const gate = (role: string, band: string, extra: object = {}) => ({ actor: { id: "p1", role }, band, surfaceClass: "written", spoken: false, bare: false, ...extra }) as never;
const run = (args: Record<string, unknown>, o: { role?: string; band?: string; run?: object } = {}) =>
  runPlacesTool({ actor: { id: "p1", role: o.role ?? "adult" }, band: o.band ?? "adult", args, callId: "c1", run: o.run ?? {}, context: [], approved: false });
const text = (r: Awaited<ReturnType<typeof run>>) => r.outcome.result?.reply?.text ?? r.outcome.userMessage ?? "";

beforeEach(() => {
  urls = []; answers = []; on = true; audits.length = 0;
  __setPlacesDepsForTests({
    enabled: () => on, audit: (row) => { audits.push({ decision: row.decision, action: row.action }); },
    get: async (url) => {
      urls.push(url);
      const hit = answers.find((answer) => answer.match.test(url));
      if (hit?.throws) throw hit.throws;
      return hit === undefined ? new Response("{}", { status: 404 }) : new Response(JSON.stringify(hit.body), { status: hit.ok === false ? 500 : 200 });
    },
  });
});
afterEach(() => __setPlacesDepsForTests(null));

describe("offer gate", () => {
  test("off until the household switches it on; then teens and adults on written turns only", () => {
    on = false;
    expect(placesAllowed(gate("adult", "adult"))).toBe(false);
    on = true;
    expect(placesAllowed(gate("adult", "adult"))).toBe(true);
    expect(placesAllowed(gate("owner", "adult"))).toBe(true);
    expect(placesAllowed(gate("teen", "teen"))).toBe(true);
    expect(placesAllowed(gate("child", "child"))).toBe(false);
    expect(placesAllowed(gate("guest", "adult"))).toBe(false);
    expect(placesAllowed(gate("adult", "adult", { spoken: true }))).toBe(false);
  });
  test("a child who calls it is refused with no outbound call", async () => {
    const result = await run({ action: "search", query: "park" }, { role: "child", band: "child" });
    expect(result.outcome.status).toBe("rejected");
    expect(urls.length).toBe(0);
  });
});

describe("search", () => {
  test("returns short rows with rounded coordinates, the attribution line, and an untrusted-only taint", async () => {
    answers.push({ match: /nominatim.*q=Central%20Park/, body: [{ name: "Central Park", display_name: "Central Park, Manhattan, New York, USA", type: "park", lat: "40.7828647", lon: "-73.9653551" }] });
    const result = await run({ action: "search", query: "Central Park" });
    expect(text(result)).toBe("p1 Central Park [park] Central Park, Manhattan, New York (40.7829, -73.9654)\nMap data from OpenStreetMap contributors.");
    expect((result.outcome.result?.data as { taint: unknown }).taint).toEqual({ untrusted: true, private: false });
    expect(urls[0]).toBe("https://nominatim.openstreetmap.org/search?format=jsonv2&limit=8&q=Central%20Park");
  });
  test("a place name cannot add query parameters", async () => {
    answers.push({ match: /nominatim/, body: [] });
    await run({ action: "search", query: "x&limit=500&format=xml" });
    expect(urls[0]).toContain("q=x%26limit%3D500%26format%3Dxml");
    expect(urls[0]!.match(/limit=/g)!.length).toBe(1);
  });
  test("no match, a server error and a busy pace each say so plainly", async () => {
    answers.push({ match: /nominatim/, body: [] });
    expect(text(await run({ action: "search", query: "zzz" }))).toBe("I found no place with that name.");
    answers.length = 0;
    answers.push({ match: /nominatim/, body: {}, ok: false });
    expect((await run({ action: "search", query: "a" })).outcome.status).toBe("failed");
    answers.length = 0;
    answers.push({ match: /nominatim/, body: {}, throws: new RateLimited() });
    expect(text(await run({ action: "search", query: "b" }))).toBe("The map service is busy. Ask again in a moment.");
  });
});

describe("nearby", () => {
  test("finds the named place once, then asks Overpass with a fixed tag around it", async () => {
    answers.push({ match: /nominatim.*q=Union%20Square/, body: [{ lat: "37.7879", lon: "-122.4074" }] });
    answers.push({ match: /overpass/, body: { elements: [{ lat: 37.788, lon: -122.408, tags: { name: "Blue Cup" } }, { lat: 37.789, lon: -122.406, tags: {} }] } });
    const result = await run({ action: "nearby", category: "cafe", near: "Union Square", radius_m: 500 });
    expect(text(result)).toBe("p1 Blue Cup (37.788, -122.408)\np2 cafe (37.789, -122.406)\nMap data from OpenStreetMap contributors.");
    const overpass = decodeURIComponent(urls[1]!.split("data=")[1]!);
    expect(overpass).toBe("[out:json][timeout:10];node(around:500,37.7879,-122.4074)[amenity=cafe];out 10;");
  });
  test("the category is a closed list: anything else is rejected before any call", async () => {
    for (const category of ["cafe]; drop", "bank", "node(around:1)"]) expect((await run({ action: "nearby", category, near: "x" })).outcome.status).toBe("rejected");
    expect((await run({ action: "nearby", category: "cafe", near: "x", radius_m: 99999 })).outcome.status).toBe("rejected");
    expect(urls.length).toBe(0);
    expect(Object.keys(PLACE_CATEGORIES)).toContain("pharmacy");
  });
  test("an unknown anchor place stops before Overpass", async () => {
    answers.push({ match: /nominatim/, body: [] });
    expect((await run({ action: "nearby", category: "park", near: "nowhere" })).outcome.status).toBe("rejected");
    expect(urls.length).toBe(1);
  });
  test("never uses the household's saved location: a nearby call with no near is refused", async () => {
    expect((await run({ action: "nearby", category: "park" })).outcome.status).toBe("rejected");
    expect(urls.length).toBe(0);
  });
});

describe("limits and spec", () => {
  test(`only ${PLACES_QUERY_BUDGET} calls per run`, async () => {
    answers.push({ match: /nominatim/, body: [] });
    const same = {};
    for (let i = 0; i < PLACES_QUERY_BUDGET; i += 1) expect((await run({ action: "search", query: "a" }, { run: same })).outcome.status).toBe("succeeded");
    expect((await run({ action: "search", query: "a" }, { run: same })).outcome.status).toBe("failed");
  });
  test("two read actions and strict arguments", async () => {
    expect(placesTool.actions).toEqual(["search", "nearby"]);
    expect(Object.keys((placesToolSpec().args as { properties: object }).properties)).toEqual(["action", "query", "category", "near", "radius_m"]);
    expect((await run({ action: "route", query: "x" })).outcome.status).toBe("rejected");
    expect(audits[0]).toEqual({ decision: "never", action: "invalid" });
  });
});

describe("consent line", () => {
  beforeEach(() => resetDb());
  test("the privacy table lists OpenStreetMap only while the household switch is on, and says what is sent", () => {
    expect(privacyConnections().some((r) => r.id === "platform:places-osm")).toBe(false);
    setHouseholdSettingValue("household.places.enabled", true);
    const entry = privacyConnections().find((r) => r.id === "platform:places-osm");
    expect(entry?.destination).toContain("nominatim.openstreetmap.org");
    expect(entry?.what).toContain("Home never sends your saved home location");
    expect(entry?.optIn).toBe(true);
    setHouseholdSettingValue("household.places.enabled", false);
    expect(privacyConnections().some((r) => r.id === "platform:places-osm")).toBe(false);
  });
});
