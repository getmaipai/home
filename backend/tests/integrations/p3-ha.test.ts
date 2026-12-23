// INTEG-P3 (design section 3.2, section 4 P3): Home Assistant OAuth sign-in, refresh, reauth and the `history` action, on fakes.
import { beforeEach, describe, expect, test } from "bun:test";
import { __resetHaOauthForTests, beginHaOauth, finishHaOauth, haAccessToken, needsReauth } from "@/lib/connectors/haOauth";
import { __resetSettingsCacheForTests, getHouseholdSettingValue } from "@/lib/settings";
import { __reloadRegistryForTests } from "@/lib/settingsRegistry";
import { runHouseTool } from "@/lib/house/tool";
import type { PersonRow } from "@/types";
import { resetDb } from "../reset-db";

const ADDRESS = "http://ha.test:8123";
const HUB = "https://hub.test";
let grants: string[] = [];
let revoked = false;
let clock = Date.parse("2026-12-07T20:00:00Z");
const fakeHa = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const url = String(input);
  const body = new URLSearchParams(String(init?.body ?? ""));
  grants.push(`${body.get("grant_type")}:${url.replace(/^https?:\/\/[^/]+/, "")}`);
  if (!url.endsWith("/auth/token")) return new Response("{}", { status: 404 });
  if (body.get("grant_type") === "authorization_code") return body.get("code") === "good-code" ? Response.json({ access_token: "access-1", refresh_token: "refresh-1", expires_in: 1800, token_type: "Bearer" }) : Response.json({ error: "invalid_grant" }, { status: 400 });
  if (body.get("grant_type") === "refresh_token") return revoked || body.get("refresh_token") !== "refresh-1" ? Response.json({ error: "invalid_grant" }, { status: 400 }) : Response.json({ access_token: "access-2", expires_in: 1800, token_type: "Bearer" });
  return new Response("{}", { status: 400 });
};
const deps = () => ({ fetch: fakeHa as unknown as typeof fetch, now: () => clock, clientId: HUB });

beforeEach(() => {
  resetDb(); __reloadRegistryForTests(); __resetSettingsCacheForTests(); __resetHaOauthForTests();
  grants = []; revoked = false; clock = Date.parse("2026-12-07T20:00:00Z");
});

describe("home assistant oauth and history (P3)", () => {
  test("oauth stores refresh token never returned", async () => {
    const begun = beginHaOauth({ address: ADDRESS, ...deps() });
    expect(begun.authorizeUrl).toContain(`${ADDRESS}/auth/authorize`);
    expect(begun.authorizeUrl).toContain(`client_id=${encodeURIComponent(HUB)}`);
    expect(begun.authorizeUrl).toContain(`state=${begun.state}`);
    const bad = await finishHaOauth({ state: begun.state, code: "wrong", ...deps() });
    expect(bad.ok).toBe(false);
    const again = beginHaOauth({ address: ADDRESS, ...deps() });
    const done = await finishHaOauth({ state: again.state, code: "good-code", ...deps() });
    expect(done.ok).toBe(true);
    const wire = JSON.stringify(done);
    expect(wire).not.toContain("refresh-1");
    expect(wire).not.toContain("access-1");
    expect(getHouseholdSettingValue("home.refresh_token")).toBe("refresh-1");
    expect(getHouseholdSettingValue("home.access_token")).toBe("access-1");
    expect(getHouseholdSettingValue("home.base_url")).toBe(ADDRESS);
    expect((await finishHaOauth({ state: again.state, code: "good-code", ...deps() })).ok).toBe(false);
  });

  test("revoked refresh starts reauth", async () => {
    const begun = beginHaOauth({ address: ADDRESS, ...deps() });
    await finishHaOauth({ state: begun.state, code: "good-code", ...deps() });
    expect(needsReauth("home_assistant", "default")).toBe(false);
    clock += 3_600_000;
    const fresh = await haAccessToken(deps());
    expect(fresh).toEqual({ ok: true, token: "access-2" });
    expect(grants).toContain("refresh_token:/auth/token");
    clock += 3_600_000;
    revoked = true;
    const dead = await haAccessToken(deps());
    expect(dead).toMatchObject({ ok: false, problem: "bad_login" });
    expect(needsReauth("home_assistant", "default")).toBe(true);
  });

  test("history returns last open time", async () => {
    const entity = { id: "cover.back_door", name: "Back door", kind: "cover" as const, area: "den", state: "closed", sensitive: null, deviceClass: null, rgb: null, brightness: null, sceneMembers: null };
    const permissions = ["see", "control"].map((level) => ({ action: `house.${level}:default/entity:cover.back_door`, effect: "allow" as const }));
    const asked: string[] = [];
    const result = await runHouseTool({
      actor: { id: "p1", role: "adult" } as PersonRow, band: "adult", args: { action: "history", targets: [{ name: "Back door" }] }, callId: "c1",
      deps: {
        loadRegistry: async () => ({ ok: true, areas: [{ id: "den", name: "Den" }], entities: [entity] }),
        permissionsOf: () => permissions, brakeMode: () => "do", audit: () => {}, now: () => new Date("2026-12-07T20:00:00"),
        history: async (entityId: string) => { asked.push(entityId); return { ok: true as const, changes: [{ state: "closed", at: "2026-12-07T18:50:00" }, { state: "open", at: "2026-12-07T18:42:00" }, { state: "closed", at: "2026-12-06T09:00:00" }] }; },
      } as never,
    });
    expect(asked).toEqual(["cover.back_door"]);
    expect(result.status).toBe("succeeded");
    expect(result.result?.reply?.text).toContain("18:42");
    expect(result.result?.reply?.text).toMatch(/open/i);
  });
});
