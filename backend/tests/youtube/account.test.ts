import { beforeEach, describe, expect, test } from "bun:test";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { __setChoicesFetchForTests } from "@/lib/stackChoicesForward";
import { db, sqlite } from "@/db";
import { issues, linkedAccounts } from "@/db/schema";
import { eq } from "drizzle-orm";
import { getYouTubeAccessToken } from "@/lib/youtubeAccount";

let calls: { path: string; body: unknown }[] = [];
let pollAnswer: unknown;
let refreshAnswer: unknown;

function fakeStack() {
  __setChoicesFetchForTests((async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    calls.push({ path, body });
    if (path.endsWith("/device")) return Response.json({ device_code: "device-secret", user_code: "ABCD-EFGH", verification_url: "https://example.test/activate", interval: 3, expires_in: 600 });
    if (path.endsWith("/poll")) return Response.json(pollAnswer);
    if (path.endsWith("/refresh")) return refreshAnswer && (refreshAnswer as { error?: string }).error ? Response.json(refreshAnswer, { status: 401 }) : Response.json(refreshAnswer);
    if (path.endsWith("/revoke")) return Response.json({ ok: true });
    return Response.json({ error: "unexpected request" }, { status: 500 });
  }) as typeof fetch);
}

async function ownerClient() {
  const client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  return client;
}

beforeEach(() => {
  resetDb(); calls = []; pollAnswer = { status: "linked", access_token: "access-secret", refresh_token: "refresh-secret", expires_in: 3600 };
  refreshAnswer = { access_token: "new-access-secret", expires_in: 3600 };
  fakeStack();
});

describe("YouTube account linking", () => {
  test("links per person and keeps both tokens encrypted and off the wire", async () => {
    const client = await ownerClient();
    const start = await client.post("/api/accounts/video-link/link");
    const startBody = await start.json();
    expect(start.status).toBe(200);
    expect(startBody).toMatchObject({ user_code: "ABCD-EFGH", verification_url: "https://example.test/activate", interval: 3 });
    expect(JSON.stringify(startBody)).not.toContain("device_code");
    await new Promise((resolve) => setTimeout(resolve, 3_010));
    const poll = await client.post("/api/accounts/video-link/link/poll");
    const pollBody = await poll.json();
    expect(poll.status).toBe(200);
    expect(JSON.stringify(pollBody)).not.toMatch(/access-secret|refresh-secret|device-secret/);
    const row = db.select().from(linkedAccounts).where(eq(linkedAccounts.provider, "youtube")).get()!;
    expect(row.verbs).toEqual(["video_read", "video_write"]);
    expect(row.secretEncrypted).not.toContain("refresh-secret");
    const raw = sqlite.query("SELECT secret_encrypted FROM linked_accounts WHERE provider = 'youtube'").all();
    expect(JSON.stringify(raw)).not.toContain("access-secret");
    expect(JSON.stringify(raw)).not.toContain("refresh-secret");
    expect(calls.map((c) => c.path)).toEqual(["/stack/v1/youtube/account/device", "/stack/v1/youtube/account/poll"]);
    // An hour later the access token is stale but the link is not; the mail and calendar list never carries it.
    expect(row.expiresAt).toBeNull();
    expect((await (await client.get("/api/accounts")).json() as { accounts: unknown[] }).accounts).toEqual([]);
    expect((await client.post("/api/accounts/video-link/link/poll")).status).toBe(400);
  });

  test("dead grants raise one Repairs issue across repeated reads", async () => {
    const client = await ownerClient();
    await client.post("/api/accounts/video-link/link");
    await new Promise((resolve) => setTimeout(resolve, 3_010));
    await client.post("/api/accounts/video-link/link/poll");
    refreshAnswer = { error: "expired", code: "expired" };
    const personId = db.select().from(linkedAccounts).where(eq(linkedAccounts.provider, "youtube")).get()!.personId;
    const real = Date.now; Date.now = () => real() + 3_590_000;
    try {
      expect(await getYouTubeAccessToken(personId)).toBeNull();
      expect(await getYouTubeAccessToken(personId)).toBeNull();
    } finally { Date.now = real; }
    const rows = db.select().from(issues).where(eq(issues.source, "youtube-account")).all();
    expect(rows).toHaveLength(1);
  });

  test("unlink calls Stack revoke and wipes the row; another person cannot see or unlink it", async () => {
    const first = await ownerClient();
    await first.post("/api/accounts/video-link/link"); await new Promise((resolve) => setTimeout(resolve, 3_010)); await first.post("/api/accounts/video-link/link/poll");
    // Own-only endpoints never accept a person id and report no linked account to another signed-in profile.
    const ownerRow = db.select().from(linkedAccounts).where(eq(linkedAccounts.provider, "youtube")).get()!;
    const created = await first.post("/api/people", { displayName: "Morgan", role: "adult", secret: "anothersecret" });
    expect(created.status).toBe(201);
    const otherId = (await created.json() as { id: string }).id;
    const other = new TestClient();
    expect((await other.post("/api/auth/verify-secret", { personId: otherId, secret: "anothersecret" })).status).toBe(200);
    expect(await (await other.get("/api/accounts/video-link")).json()).toMatchObject({ linked: false });
    expect((await other.delete("/api/accounts/video-link")).status).toBe(200);
    expect(db.select().from(linkedAccounts).where(eq(linkedAccounts.id, ownerRow.id)).get()!.secretEncrypted).not.toBe("");
    expect((await first.delete("/api/accounts/video-link")).status).toBe(200);
    expect(db.select().from(linkedAccounts).where(eq(linkedAccounts.id, ownerRow.id)).get()!.secretEncrypted).toBe("");
    expect(calls.at(-1)).toMatchObject({ path: "/stack/v1/youtube/account/revoke", body: { token: "refresh-secret" } });
  });

  test("deleting a person wipes their link and revokes it", async () => {
    const owner = await ownerClient();
    const created = await owner.post("/api/people", { displayName: "Morgan", role: "adult", secret: "anothersecret" });
    const otherId = (await created.json() as { id: string }).id;
    const other = new TestClient();
    await other.post("/api/auth/verify-secret", { personId: otherId, secret: "anothersecret" });
    await other.post("/api/accounts/video-link/link"); await new Promise((resolve) => setTimeout(resolve, 3_010)); await other.post("/api/accounts/video-link/link/poll");
    expect((await owner.delete(`/api/people/${otherId}`)).status).toBe(200);
    const rows = db.select().from(linkedAccounts).where(eq(linkedAccounts.provider, "youtube")).all();
    expect(rows.every((row) => row.secretEncrypted === "")).toBe(true);
    expect(calls.at(-1)).toMatchObject({ path: "/stack/v1/youtube/account/revoke" });
  });

  test("a guest is refused with a clear next step", async () => {
    const owner = await ownerClient();
    const res = await owner.post("/api/people", { displayName: "Visitor", role: "guest" });
    const guestId = (await res.json() as { id: string }).id;
    const guest = new TestClient(); await guest.post("/api/auth/select", { personId: guestId });
    const denied = await guest.post("/api/accounts/video-link/link");
    expect(denied.status).toBe(403);
    expect((await denied.json() as { error: string }).error).toMatch(/adult|manager|Home/i);
  });

  test("no playback module imports the account helper", () => {
    const result = Bun.spawnSync(["rg", "-l", "youtubeAccount", "src/lib/media", "src/lib/videos", "src/lib/music", "src/lib/films"]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout.toString()).toBe("");
  });
});
