import { beforeEach, describe, expect, test } from "bun:test";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { __setChoicesFetchForTests } from "@/lib/stackChoicesForward";
import { __resetYouTubeFlowsForTests } from "@/lib/youtubeAccount";

beforeEach(() => {
  resetDb();
  __resetYouTubeFlowsForTests();
  __setChoicesFetchForTests((async (input: string | URL | Request) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith("/device")) return Response.json({ device_code: "device-secret", user_code: "ABCD-EFGH", verification_url: "https://example.test/activate", interval: 3, expires_in: 600 });
    return Response.json({ error: "unexpected request" }, { status: 500 });
  }) as typeof fetch);
});

const rows = async (c: TestClient, scope: string) => JSON.stringify(await (await c.post("/api/plugins/video/data/channels", { scope: `youtube-account-${scope}` })).json());

describe("account tab", () => {
  test("offers the link, then shows the code and address but never the device code", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    expect(await rows(owner, "link")).toContain("Link my account");
    expect(await rows(owner, "sync")).not.toContain("linked");
    expect((await owner.post("/api/plugins/video/account/link")).status).toBe(200);
    const code = await rows(owner, "code");
    expect(code).toContain("ABCD-EFGH");
    expect(code).toContain("https://example.test/activate");
    expect(code).not.toContain("device-secret");
    expect(await rows(owner, "link")).not.toContain("Link my account");
    // Asked again before the wait is over: says so, and sends nothing more.
    expect((await owner.post("/api/plugins/video/account/poll")).status).toBe(409);
  });

  test("a child gets no rows and no buttons", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const made = (await (await owner.post("/api/people", { displayName: "Pippa", role: "child", secret: "childsecret" })).json()) as { id: string };
    const child = new TestClient();
    await child.post("/api/auth/verify-secret", { personId: made.id, secret: "childsecret" });
    expect(await rows(child, "link")).not.toContain("Link my account");
    for (const path of ["link", "poll", "sync"]) expect((await child.post(`/api/plugins/video/account/${path}`)).status).toBe(403);
  });
});
