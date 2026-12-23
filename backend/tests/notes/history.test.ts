import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { db } from "@/db";
import { toolAudit, toolUndo } from "@/db/schema";
import { setNotesDataRootForTests, setVaultReadOnly } from "@/lib/notes/vault";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";

let root = "";
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "notes-history-")); setNotesDataRootForTests(root); resetDb(); });
afterEach(() => { setNotesDataRootForTests(null); rmSync(root, { recursive: true, force: true }); });
const json = async (res: Response) => (await res.json()) as any;
async function household() {
  const owner = new TestClient();
  const setup = await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const ownerId = ((await setup.json()) as { person: { id: string } }).person.id;
  const adult = (await (await owner.post("/api/people", { displayName: "Pat", role: "adult", secret: "0000" })).json()) as { id: string };
  const adultClient = new TestClient(); await adultClient.post("/api/auth/verify-secret", { personId: adult.id, secret: "0000" });
  return { owner, ownerId, adultClient };
}
const idOf = async (c: TestClient, title: string) => (await json(await c.get("/api/notes"))).notes.find((n: any) => n.title === title).id as string;
// A note with three versions: created, then edited twice, each one git commit.
async function threeVersions(c: TestClient, title = "Tea") {
  const made = await json(await c.post("/api/notes", { title, body: "green tea" }));
  const created = { id: await idOf(c, title), hash: made.hash as string };
  let hash = created.hash;
  for (const body of ["black tea", "white tea"]) { const r = await json(await c.put(`/api/notes/${created.id}`, { title, body, expected_hash: hash })); hash = r.hash; }
  return { id: created.id as string, hash };
}

describe("notes history", () => {
  test("lists the note's commits newest first with short id, time and a one-line message", async () => {
    const { owner } = await household(); const { id } = await threeVersions(owner);
    const res = await owner.get(`/api/notes/${id}/history`); expect(res.status).toBe(200);
    const { versions } = await json(res);
    expect(versions.length).toBe(3);
    expect(Object.keys(versions[0]).sort()).toEqual(["commit", "message", "time"]);
    expect(versions[0].commit).toMatch(/^[0-9a-f]{10}$/); expect(versions[0].message).toBe("note: Tea");
    expect(versions[0].message).not.toContain("tea tea");
    const times = versions.map((v: any) => Date.parse(v.time)); expect(times[0]).toBeGreaterThanOrEqual(times[2]);
    const old = await json(await owner.get(`/api/notes/${id}/history/${versions[2].commit}`));
    expect(old.body).toBe("green tea"); expect(old.title).toBe("Tea");
  });
  test("history never lists another note's commits", async () => {
    const { owner } = await household(); const a = await threeVersions(owner, "Tea");
    await owner.post("/api/notes", { title: "Coffee", body: "beans" }); const b = { id: await idOf(owner, "Coffee") };
    expect((await json(await owner.get(`/api/notes/${a.id}/history`))).versions.length).toBe(3);
    const coffee = (await json(await owner.get(`/api/notes/${b.id}/history`))).versions;
    expect(coffee.length).toBe(1);
    expect((await owner.get(`/api/notes/${a.id}/history/${coffee[0].commit}`)).status).toBe(404);
  });
  test("another person's note id is a 404 on all three routes", async () => {
    const { owner, adultClient } = await household(); const { id, hash } = await threeVersions(owner);
    const commit = (await json(await owner.get(`/api/notes/${id}/history`))).versions[0].commit;
    expect((await adultClient.get(`/api/notes/${id}/history`)).status).toBe(404);
    expect((await adultClient.get(`/api/notes/${id}/history/${commit}`)).status).toBe(404);
    expect((await adultClient.post(`/api/notes/${id}/restore`, { commit, hash })).status).toBe(404);
  });
  test("a bad commit id is a 400 and never reaches git", async () => {
    const { owner } = await household(); const { id, hash } = await threeVersions(owner);
    for (const bad of ["zzzzzzz", "abc", "--output=/tmp/x", "HEAD", "a".repeat(41)]) {
      expect((await owner.get(`/api/notes/${id}/history/${encodeURIComponent(bad)}`)).status).toBe(400);
      expect((await owner.post(`/api/notes/${id}/restore`, { commit: bad, hash })).status).toBe(400);
    }
    expect((await owner.get(`/api/notes/${id}/history/${"0".repeat(10)}`)).status).toBe(404);
  });
  test("restore writes the old text as a new commit, keeps the older ones, and leaves an undo receipt and an audit row", async () => {
    const { owner } = await household(); const { id, hash } = await threeVersions(owner);
    const versions = (await json(await owner.get(`/api/notes/${id}/history`))).versions;
    const undoBefore = db.select().from(toolUndo).all().length; const auditBefore = db.select().from(toolAudit).all().length;
    const res = await owner.post(`/api/notes/${id}/restore`, { commit: versions[2].commit, hash }); expect(res.status).toBe(200);
    const saved = await json(res); const now = await json(await owner.get(`/api/notes/${id}`));
    expect(now.body).toBe("green tea"); expect(now.hash).toBe(saved.hash);
    const after = (await json(await owner.get(`/api/notes/${id}/history`))).versions;
    expect(after.length).toBe(4); expect(after.slice(1).map((v: any) => v.commit)).toEqual(versions.map((v: any) => v.commit));
    expect(db.select().from(toolUndo).all().length).toBe(undoBefore + 1); expect(db.select().from(toolAudit).all().length).toBe(auditBefore + 1);
  });
  test("a stale hash is a 409 and nothing changes", async () => {
    const { owner } = await household(); const { id } = await threeVersions(owner);
    const versions = (await json(await owner.get(`/api/notes/${id}/history`))).versions;
    const res = await owner.post(`/api/notes/${id}/restore`, { commit: versions[2].commit, hash: "0".repeat(64) });
    expect(res.status).toBe(409);
    expect((await json(await owner.get(`/api/notes/${id}`))).body).toBe("white tea");
    expect((await json(await owner.get(`/api/notes/${id}/history`))).versions.length).toBe(3);
  });
  test("a read-only vault refuses a restore but still shows its history", async () => {
    const { owner, ownerId } = await household(); const { id, hash } = await threeVersions(owner);
    setVaultReadOnly(root, { scope: "person", ownerPersonId: ownerId }, true);
    const versions = (await json(await owner.get(`/api/notes/${id}/history`))).versions; expect(versions.length).toBe(3);
    expect((await owner.post(`/api/notes/${id}/restore`, { commit: versions[2].commit, hash })).status).toBe(403);
  });
  test("a child without notes access is refused, and a household restore needs an admin", async () => {
    const { owner, adultClient } = await household();
    const kid = (await (await owner.post("/api/people", { displayName: "Nova", role: "child" })).json()) as { id: string };
    const kidClient = new TestClient(); await kidClient.post("/api/auth/select", { personId: kid.id });
    expect((await kidClient.get("/api/notes/x/history")).status).toBe(403);
    expect((await kidClient.post("/api/notes/x/restore", { commit: "abcdef1", hash: "h" })).status).toBe(403);
    const made = await json(await owner.post("/api/notes", { title: "Rules", body: "one", vault: "household" })); const created = { id: await idOf(owner, "Rules"), hash: made.hash as string };
    const edited = await json(await owner.put(`/api/notes/${created.id}`, { title: "Rules", body: "two", expected_hash: created.hash }));
    const versions = (await json(await adultClient.get(`/api/notes/${created.id}/history`))).versions; expect(versions.length).toBe(2);
    expect((await adultClient.post(`/api/notes/${created.id}/restore`, { commit: versions[1].commit, hash: edited.hash })).status).toBe(403);
    expect((await owner.post(`/api/notes/${created.id}/restore`, { commit: versions[1].commit, hash: edited.hash })).status).toBe(200);
  });
});
