// HL-03: the media tool against fake Plex and Overseerr: gate, maturity cap, lookup, a parked and journaled request, undo.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { takeScreenTurn } from "@/lib/perception/mediaDialogue";
import { maturityAllows } from "./maturity";
import { MEDIA_QUERY_BUDGET, __setMediaDepsForTests, mediaAllowed, mediaTool, mediaToolSpec, runMediaTool } from "./media";
import { householdRunnersFor } from "./undo";

const PLEX = "http://192.168.1.21:32400";
const SEERR = "http://192.168.1.22:5055";
type Seen = { url: string; method: string; headers: Headers; body: string | null };
let seen: Seen[] = [];
let routes: Record<string, unknown> = {};
let settings: Record<string, unknown> = {};
let people: Record<string, Record<string, string>> = {};
const audits: { decision: string; action: string }[] = [];
const restores: unknown[] = [];
const fakeFetch = async (input: string, init: RequestInit): Promise<Response> => {
  const path = input.replace(/^http:\/\/[^/]+/, "");
  const method = String(init.method ?? "GET");
  seen.push({ url: input, method, headers: new Headers(init.headers), body: typeof init.body === "string" ? init.body : null });
  const hit = routes[`${method} ${path}`];
  return hit === undefined ? new Response("{}", { status: 404 }) : new Response(JSON.stringify(hit), { status: 200 });
};
const gate = (id = "p1", role = "adult", extra: object = {}) => ({ actor: { id, role }, band: role === "child" ? "child" : role === "teen" ? "teen" : "adult", surfaceClass: "written", spoken: false, bare: false, ...extra }) as never;
const run = (args: Record<string, unknown>, o: { id?: string; band?: string; callId?: string; run?: object } = {}) =>
  runMediaTool({ actor: { id: o.id ?? "p1", role: "adult" }, band: o.band ?? "adult", args, callId: o.callId ?? "c1", run: o.run ?? {}, context: [], approved: false });
const text = (r: Awaited<ReturnType<typeof run>>) => r.outcome.result?.reply?.text ?? r.outcome.userMessage ?? "";

beforeEach(() => {
  seen = []; routes = {}; audits.length = 0; restores.length = 0;
  settings = { "household.plex.url": PLEX, "household.overseerr.url": SEERR };
  people = { p1: { "person.plex.token": "plex-tok", "person.overseerr.api_key": "seerr-key" }, kid: { "person.plex.token": "kid-tok" }, teen: { "person.plex.token": "t-tok", "person.overseerr.api_key": "t-key" } };
  __setMediaDepsForTests({
    fetch: fakeFetch, setting: (key) => settings[key], personSetting: (id, key) => people[id]?.[key],
    audit: (row) => { audits.push({ decision: row.decision, action: row.action }); },
    journal: (async (_i: unknown, snap: () => Promise<unknown>, apply: () => Promise<{ result: unknown; restore: unknown }>) => { await snap(); const done = await apply(); restores.push(done.restore); return { result: done.result, entryId: "j1" }; }) as never,
  });
});
afterEach(() => __setMediaDepsForTests(null));

describe("maturity cap", () => {
  test("child G and PG, teen up to PG-13, adult everything; unrated is hidden from minors", () => {
    expect(["G", "TV-Y7", "PG", "TV-PG"].every((r) => maturityAllows("child", r))).toBe(true);
    expect(["PG-13", "TV-14", "R", "TV-MA", "", undefined, "gb/15"].some((r) => maturityAllows("child", r))).toBe(false);
    expect(maturityAllows("teen", "PG-13")).toBe(true);
    expect(["R", "TV-MA", "NC-17", undefined].some((r) => maturityAllows("teen", r))).toBe(false);
    expect(maturityAllows("adult", "NC-17")).toBe(true);
    expect(maturityAllows("adult", undefined)).toBe(true);
    expect(maturityAllows("mystery", "R")).toBe(false);
  });
});

describe("offer gate", () => {
  test("either service linked for this person offers the tool; neither does not; no public address", () => {
    expect(mediaAllowed(gate())).toBe(true);
    expect(mediaAllowed(gate("kid", "child"))).toBe(true);
    expect(mediaAllowed(gate("nobody"))).toBe(false);
    settings["household.plex.url"] = "https://plex.example.com";
    expect(mediaAllowed(gate("kid", "child"))).toBe(false);
    expect(mediaAllowed(gate("p1", "adult", { spoken: true }))).toBe(false);
  });
});

describe("plex search and recent", () => {
  const hub = { MediaContainer: { Hub: [{ Metadata: [
    { type: "movie", title: "Gentle Bears", year: 2020, contentRating: "G", summary: "Cozy." },
    { type: "movie", title: "Grim Night", year: 2021, contentRating: "R", summary: "Dark." },
    { type: "movie", title: "No Rating", year: 2019 },
    { type: "show", title: "Teen Drama", year: 2022, contentRating: "TV-14" },
    { type: "artist", title: "A Band", contentRating: "G" },
  ] }] } };
  test("uses the person's own token and cuts by band", async () => {
    routes["GET /hubs/search?query=bears&limit=15"] = hub;
    const adult = await run({ action: "search", query: "bears" });
    expect(seen[0]!.headers.get("x-plex-token")).toBe("plex-tok");
    expect(text(adult)).toContain("Grim Night (2021) [movie R]");
    expect(text(adult)).toContain("No Rating");
    expect(text(adult)).not.toContain("A Band");
    expect((adult.outcome.result?.data as { taint: unknown }).taint).toEqual({ untrusted: true, private: true });
    const kid = await run({ action: "search", query: "bears" }, { id: "kid", band: "child" });
    expect(text(kid)).toContain("Gentle Bears");
    expect(text(kid)).not.toMatch(/Grim Night|No Rating|Teen Drama/);
    expect(seen[1]!.headers.get("x-plex-token")).toBe("kid-tok");
    const teen = await run({ action: "search", query: "bears" }, { id: "teen", band: "teen" });
    expect(text(teen)).toContain("Teen Drama");
    expect(text(teen)).not.toContain("Grim Night");
  });
  test("recent reads recently added, still capped", async () => {
    routes["GET /library/recentlyAdded?X-Plex-Container-Start=0&X-Plex-Container-Size=30"] = { MediaContainer: { Metadata: hub.MediaContainer.Hub[0]!.Metadata } };
    const kid = await run({ action: "recent" }, { id: "kid", band: "child" });
    expect(text(kid)).toContain("Gentle Bears");
    expect(text(kid)).not.toContain("Grim Night");
  });
  test("a person with no Plex token is told so, with no call", async () => {
    people.p1 = { "person.overseerr.api_key": "seerr-key" };
    const result = await run({ action: "search", query: "x" });
    expect(result.outcome.status).toBe("rejected");
    expect(seen.length).toBe(0);
  });
});

describe("overseerr lookup and requests", () => {
  test("lookup rows carry the tmdb number; minors do not see adult-flagged titles", async () => {
    routes["GET /api/v1/search?query=night&page=1"] = { results: [
      { id: 11, mediaType: "movie", title: "Night Show", releaseDate: "2020-05-01", adult: false, mediaInfo: { status: 5 } },
      { id: 12, mediaType: "movie", title: "Late Night", releaseDate: "2021-01-01", adult: true },
      { id: 13, mediaType: "person", name: "Someone" },
    ] };
    const adult = await run({ action: "lookup", query: "night" });
    expect(text(adult)).toContain("m1 Night Show (2020) [movie tmdb 11, available]");
    expect(text(adult)).toContain("Late Night");
    expect(seen[0]!.headers.get("x-api-key")).toBe("seerr-key");
    const teen = await run({ action: "lookup", query: "night" }, { id: "teen", band: "teen" });
    expect(text(teen)).not.toContain("Late Night");
    expect(text(teen)).not.toContain("Someone");
  });
  test("requests lists the person's own through auth/me", async () => {
    routes["GET /api/v1/auth/me"] = { id: 7 };
    routes["GET /api/v1/user/7/requests?take=15&skip=0"] = { results: [{ status: 1, media: { mediaType: "movie", tmdbId: 11, status: 2 } }] };
    expect(text(await run({ action: "requests" }))).toBe("r1 movie tmdb 11: waiting for approval, requested");
  });
});

describe("request", () => {
  const details = { title: "Night Show", releaseDate: "2020-05-01", adult: false };
  test("asks first, then posts once, journals a withdraw recipe, and says it can be undone", async () => {
    routes["GET /api/v1/movie/11"] = details;
    routes["POST /api/v1/request"] = { id: 99 };
    const args = { action: "request", media_type: "movie", tmdb_id: 11 };
    const first = await run(args);
    expect(first.parked?.prompt).toBe("Request Night Show (2020) on Overseerr? A household admin may still need to approve it.");
    expect(seen.some((call) => call.method === "POST")).toBe(false);
    expect(audits.at(-1)).toEqual({ decision: "ask", action: "request" });
    const yes = await run(args, { callId: "resumed:c1", run: {} });
    expect(yes.outcome.status).toBe("succeeded");
    expect(text(yes)).toContain("Requested Night Show (2020)");
    const post = seen.find((call) => call.method === "POST")!;
    expect(JSON.parse(post.body!)).toEqual({ mediaType: "movie", mediaId: 11 });
    expect(restores).toEqual([{ kind: "overseerr_request_delete", requestId: 99 }]);
    const again = await run(args, { callId: "resumed:c2" });
    expect(again.outcome.status).toBe("rejected");
  });
  test("a tv request asks for every season", async () => {
    routes["GET /api/v1/tv/5"] = { name: "Some Show", firstAirDate: "2018-01-01" };
    routes["POST /api/v1/request"] = { id: 3 };
    const args = { action: "request", media_type: "tv", tmdb_id: 5 };
    await run(args);
    await run(args, { callId: "resumed:x" });
    expect(JSON.parse(seen.find((call) => call.method === "POST")!.body!)).toEqual({ mediaType: "tv", mediaId: 5, seasons: "all" });
  });
  test("a resumed call that was never parked does nothing", async () => {
    routes["GET /api/v1/movie/11"] = details;
    const result = await run({ action: "request", media_type: "movie", tmdb_id: 11 }, { callId: "resumed:z" });
    expect(result.outcome.status).toBe("rejected");
    expect(seen.some((call) => call.method === "POST")).toBe(false);
  });
  test("a child cannot request, and a teen cannot request an adult-flagged title", async () => {
    routes["GET /api/v1/movie/11"] = { ...details, adult: true };
    const child = await run({ action: "request", media_type: "movie", tmdb_id: 11 }, { id: "p1", band: "child" });
    expect(child.outcome.status).toBe("rejected");
    const teen = await run({ action: "request", media_type: "movie", tmdb_id: 11 }, { id: "teen", band: "teen" });
    expect(teen.outcome.userMessage).toBe("That title is not available to you.");
    expect(teen.parked).toBeUndefined();
  });
  test("when Overseerr refuses, nothing is journaled as done and the person is told", async () => {
    routes["GET /api/v1/movie/11"] = details;
    const args = { action: "request", media_type: "movie", tmdb_id: 11 };
    await run(args);
    const result = await run(args, { callId: "resumed:q" });
    expect(result.outcome.status).toBe("failed");
    expect(text(result)).toBe("Overseerr did not take that request. Nothing was requested.");
  });
});

describe("undo runner", () => {
  test("withdraws only a numeric request id with the person's own key", async () => {
    const calls: { method: string; url: string; key: string | null }[] = [];
    const runners = householdRunnersFor({ id: "p1" }, { fetch: async (url, init) => { calls.push({ method: String(init.method), url, key: new Headers(init.headers).get("x-api-key") }); return new Response("", { status: 204 }); } });
    await expect(runners.overseerr_request_delete!({ kind: "overseerr_request_delete", requestId: "99; drop" }, null)).rejects.toThrow("cannot be withdrawn");
    // No key or address in this person's settings: it refuses before any network call.
    await expect(runners.overseerr_request_delete!({ kind: "overseerr_request_delete", requestId: 99 }, null)).rejects.toThrow("not linked");
    expect(calls.length).toBe(0);
  });
});

describe("limits and spec", () => {
  test(`only ${MEDIA_QUERY_BUDGET} lookups per run`, async () => {
    routes["GET /hubs/search?query=x&limit=15"] = { MediaContainer: { Hub: [] } };
    const same = {};
    for (let i = 0; i < MEDIA_QUERY_BUDGET; i += 1) expect((await run({ action: "search", query: "x" }, { run: same })).outcome.status).toBe("succeeded");
    expect((await run({ action: "search", query: "x" }, { run: same })).outcome.status).toBe("failed");
  });
  test("one tool, one action enum; request is the only write", () => {
    expect((mediaToolSpec().args as { properties: { action: { enum: string[] } } }).properties.action.enum).toEqual(["search", "recent", "lookup", "request", "requests", "now_playing", "recently_added"]);
    expect(mediaTool.actions.filter((a) => !mediaTool.readActions.includes(a))).toEqual(["request"]);
    expect(JSON.stringify(mediaToolSpec()).length).toBeLessThan(1100);
  });
  test("invalid arguments are rejected before any call", async () => {
    expect((await run({ action: "request", media_type: "game", tmdb_id: 1 })).outcome.status).toBe("rejected");
    expect((await run({ action: "burn" })).outcome.status).toBe("rejected");
    expect(seen.length).toBe(0);
  });
});

test("now_playing that names titles marks the turn as holding what is on a screen; a list with no titles does not", async () => {
  settings["household.plex.owner_token"] = "owner-tok";
  routes["GET /status/sessions"] = { MediaContainer: { Metadata: [{ title: "The Long Harbor", Player: { title: "Den TV", state: "playing" }, User: { title: "Sage" } }] } };
  const look = (role: string, turnId: string) => runMediaTool({ actor: { id: "p1", role }, band: "adult", args: { action: "now_playing" }, callId: "c1", run: {}, context: [], approved: false, turnId } as never);
  await look("owner", "turn-full");
  expect(takeScreenTurn("turn-full")).toBe("used");
  await look("adult", "turn-plain");
  expect(takeScreenTurn("turn-plain")).toBeNull();
});
