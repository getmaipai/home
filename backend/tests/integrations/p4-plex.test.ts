// INTEG-P4 (design section 3.4, A5): Plex discovery by GDM, the PIN sign-in, now_playing and recently_added, on fakes.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { __resetDiscoveryForTests, __setDiscoveryDepsForTests, runDiscovery } from "@/lib/connectors/discovery";
import { pollPlexPin, startPlexPin } from "@/lib/connectors/plexPin";
import { __setMediaDepsForTests, runMediaTool } from "@/lib/household/media";
import { resetDb } from "../reset-db";

const PLEX = "http://plex.test:32400";
let routes: Record<string, unknown> = {};
let settings: Record<string, unknown> = {};
let people: Record<string, Record<string, string>> = {};
const fakeFetch = async (input: string, _init: RequestInit): Promise<Response> => {
  const path = input.replace(/^https?:\/\/[^/]+/, "").split("?")[0]!;
  const hit = routes[path];
  return hit === undefined ? new Response("{}", { status: 404 }) : new Response(JSON.stringify(hit), { status: 200 });
};
const run = (args: Record<string, unknown>, o: { id: string; role: string; band: string }) =>
  runMediaTool({ actor: { id: o.id, role: o.role }, band: o.band, args, callId: "c1", run: {}, context: [], approved: false });
const text = (r: Awaited<ReturnType<typeof run>>) => r.outcome.result?.reply?.text ?? r.outcome.userMessage ?? "";

beforeEach(() => {
  resetDb(); __resetDiscoveryForTests();
  routes = {}; settings = { "household.plex.url": PLEX, "household.plex.owner_token": "owner-tok" };
  people = { adult: { "person.plex.token": "a-tok" }, boss: { "person.plex.token": "b-tok" }, kid: { "person.plex.token": "k-tok" } };
  __setMediaDepsForTests({ fetch: fakeFetch, allowAnyAddress: true, setting: (key: string) => settings[key], personSetting: (id: string, key: string) => people[id]?.[key], audit: () => {}, now: () => Date.parse("2026-12-07T20:00:00") } as never);
});
afterEach(() => { __setMediaDepsForTests(null); __setDiscoveryDepsForTests(null); });

describe("plex (P4)", () => {
  test("gdm card keyed by machineIdentifier", async () => {
    const reply = { address: "plex.test", fields: { "Resource-Identifier": "mid-abc123", Name: "Family Plex", Port: "32400", Version: "1.41.3" } };
    __setDiscoveryDepsForTests({ gdm: async () => [reply, reply] });
    const cards = await runDiscovery();
    const plex = cards.filter((card) => card.type === "plex");
    expect(plex).toHaveLength(1);
    expect(plex[0]).toMatchObject({ id: "plex:mid-abc123", uniqueId: "mid-abc123", label: "Family Plex", address: "http://plex.test:32400", version: "1.41.3" });
  });

  test("pin poll stores token", async () => {
    const calls: string[] = [];
    let polls = 0;
    const plexTv = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input); calls.push(`${init?.method ?? "GET"} ${url.replace(/^https:\/\/[^/]+/, "").split("?")[0]}`);
      if (url.includes("/api/v2/pins") && init?.method === "POST") return Response.json({ id: 4242, code: "ABCD", authToken: null });
      polls += 1;
      return Response.json({ id: 4242, code: "ABCD", authToken: polls < 2 ? null : "plex-secret-token" });
    }) as unknown as typeof fetch;
    const stored: Array<[string, string]> = [];
    const started = await startPlexPin({ fetch: plexTv, clientId: "hub-test" });
    expect(started).toMatchObject({ id: 4242, code: "ABCD" });
    expect(started.authUrl).toContain("app.plex.tv/auth");
    expect(started.authUrl).toContain("code=ABCD");
    expect(calls[0]).toBe("POST /api/v2/pins");
    const waiting = await pollPlexPin({ id: 4242, personId: "adult", fetch: plexTv, clientId: "hub-test", store: (person: string, token: string) => { stored.push([person, token]); } });
    expect(waiting).toEqual({ status: "waiting" });
    expect(stored).toHaveLength(0);
    const linked = await pollPlexPin({ id: 4242, personId: "adult", fetch: plexTv, clientId: "hub-test", store: (person: string, token: string) => { stored.push([person, token]); } });
    expect(linked).toEqual({ status: "linked" });
    expect(stored).toEqual([["adult", "plex-secret-token"]]);
    expect(JSON.stringify(linked)).not.toContain("plex-secret-token");
  });

  test("non-admin sees devices not titles", async () => {
    routes["/status/sessions"] = { MediaContainer: { Metadata: [{ type: "movie", title: "Secret Movie", User: { title: "Dana" }, Player: { title: "Living Room TV", state: "playing" } }] } };
    const adult = await run({ action: "now_playing" }, { id: "adult", role: "adult", band: "adult" });
    expect(adult.outcome.status).toBe("succeeded");
    expect(text(adult)).toContain("Living Room TV");
    expect(text(adult)).not.toContain("Secret Movie");
    const admin = await run({ action: "now_playing" }, { id: "boss", role: "admin", band: "adult" });
    expect(text(admin)).toContain("Secret Movie");
    expect(text(admin)).toContain("Living Room TV");
    const teen = await run({ action: "now_playing" }, { id: "kid", role: "child", band: "child" });
    expect(teen.outcome.status).toBe("rejected");
  });

  test("child recently_added respects cap", async () => {
    routes["/library/recentlyAdded"] = { MediaContainer: { Metadata: [
      { type: "movie", title: "Kind Bear", contentRating: "G", year: 2024, ratingKey: "1" },
      { type: "movie", title: "Grim Night", contentRating: "R", year: 2024, ratingKey: "2" },
      { type: "show", title: "Mystery Box", year: 2024, ratingKey: "3" },
    ] } };
    const child = await run({ action: "recently_added" }, { id: "kid", role: "child", band: "child" });
    expect(child.outcome.status).toBe("succeeded");
    expect(text(child)).toContain("Kind Bear");
    expect(text(child)).not.toContain("Grim Night");
    expect(text(child)).not.toContain("Mystery Box");
    const adult = await run({ action: "recently_added" }, { id: "adult", role: "adult", band: "adult" });
    expect(text(adult)).toContain("Grim Night");
  });
});
