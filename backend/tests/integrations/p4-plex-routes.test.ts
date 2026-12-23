// INTEG-P4: the Plex PIN sign-in over HTTP. Any adult links their own Plex account; the token lands in their own settings and is never returned.
import { beforeEach, describe, expect, test } from "bun:test";
import { __setPlexPinFetchForTests } from "@/lib/connectors/plexPin";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";

let polls = 0;
const plexTv = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  if (url.includes("/api/v2/pins") && init?.method === "POST") return Response.json({ id: 4242, code: "ABCD", authToken: null });
  polls += 1;
  return Response.json({ id: 4242, code: "ABCD", authToken: polls < 2 ? null : "plex-secret-token" });
}) as unknown as typeof fetch;

let client: TestClient;
beforeEach(async () => {
  resetDb(); polls = 0; __setPlexPinFetchForTests(plexTv);
  client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
});

describe("plex pin routes (P4)", () => {
  test("pin routes link the signed-in person and never return the token", async () => {
    const started = await client.post("/api/integrations/plex/pin", {});
    expect(started.status).toBe(200);
    const body = await started.json() as { id: number; authUrl: string };
    expect(body.id).toBe(4242);
    expect(body.authUrl).toContain("app.plex.tv/auth");
    const first = await client.post(`/api/integrations/plex/pin/${body.id}/poll`, {});
    expect(await first.json()).toEqual({ status: "waiting" });
    const second = await client.post(`/api/integrations/plex/pin/${body.id}/poll`, {});
    const text = await second.text();
    expect(JSON.parse(text)).toEqual({ status: "linked" });
    expect(text).not.toContain("plex-secret-token");
  });
  test("pin routes refuse a signed-out caller", async () => {
    const anon = new TestClient();
    expect((await anon.post("/api/integrations/plex/pin", {})).status).toBe(401);
  });
});
