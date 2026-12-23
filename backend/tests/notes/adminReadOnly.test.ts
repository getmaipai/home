import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { toolAudit } from "@/db/schema";
import { ensureVault, setNotesDataRootForTests, vaultPath } from "@/lib/notes/vault";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";

let root = "";
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "notes-admin-ro-")); setNotesDataRootForTests(root); resetDb(); });
afterEach(() => { setNotesDataRootForTests(null); rmSync(root, { recursive: true, force: true }); });
const json = async (res: Response) => (await res.json()) as any;

async function household() {
  const owner = new TestClient();
  const setup = await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const ownerId = ((await setup.json()) as { person: { id: string } }).person.id;
  const kid = (await (await owner.post("/api/people", { displayName: "Nova", role: "child" })).json()) as { id: string };
  const adult = (await (await owner.post("/api/people", { displayName: "Marlow", role: "adult", secret: "0000" })).json()) as { id: string };
  return { owner, ownerId, kid, adult };
}

describe("admin read-only notes folders", () => {
  test("signed out 401; a child and an adult are refused with a plain message", async () => {
    const { kid, adult, owner } = await household();
    expect((await new TestClient().get("/api/notes/admin/vaults")).status).toBe(401);
    for (const p of [kid, adult]) {
      const c = new TestClient();
      if (p === kid) await c.post("/api/auth/select", { personId: p.id }); else await c.post("/api/auth/verify-secret", { personId: p.id, secret: "0000" });
      const list = await c.get("/api/notes/admin/vaults");
      expect(list.status).toBe(403); expect((await json(list)).error).toMatch(/owner or an admin/);
      const put = await c.put(`/api/notes/admin/vaults/person/${p.id}/read-only`, { readOnly: true });
      expect(put.status).toBe(403);
    }
    expect((await owner.get("/api/notes/admin/vaults")).status).toBe(200);
  });

  test("the admin lists the household and each person with name, count and flag, no note content", async () => {
    const { owner, ownerId, kid } = await household();
    const res = await owner.get("/api/notes/admin/vaults"); expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.vaults[0]).toMatchObject({ scope: "household", ownerPersonId: null, readOnly: false, noteCount: 0 });
    const names = body.vaults.filter((v: any) => v.scope === "person").map((v: any) => v.ownerDisplayName);
    expect(names).toContain("Nova"); expect(names).toContain("Sage");
    expect(body.vaults.find((v: any) => v.ownerPersonId === ownerId).readOnly).toBe(false);
    expect(JSON.stringify(body)).not.toContain("body");
    expect(kid.id).not.toBe(ownerId);
  });

  test("toggle on refuses a notes write, toggle off allows it, one audit row per change", async () => {
    const { owner, ownerId, kid, adult } = await household();
    const url = `/api/notes/admin/vaults/person/${adult.id}/read-only`;
    const on = await owner.put(url, { readOnly: true });
    expect(on.status).toBe(200); expect((await json(on)).readOnly).toBe(true);
    expect(existsSync(join(vaultPath(root, { scope: "person", ownerPersonId: adult.id }), ".maipai-readonly"))).toBe(true);
    expect((await json(await owner.get("/api/notes/admin/vaults"))).vaults.find((v: any) => v.ownerPersonId === adult.id).readOnly).toBe(true);
    const kidClient = new TestClient(); await kidClient.post("/api/auth/verify-secret", { personId: adult.id, secret: "0000" });
    const refused = await kidClient.post("/api/notes", { title: "Nope", body: "text" });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(await json(refused))).toMatch(/read-only/);
    const off = await owner.put(url, { readOnly: false });
    expect((await json(off)).readOnly).toBe(false);
    expect((await kidClient.post("/api/notes", { title: "Fine", body: "text" })).status).toBeLessThan(300);
    const rows = db.select().from(toolAudit).where(eq(toolAudit.personId, ownerId)).all().filter((r) => r.tool === "notes" && r.action.startsWith("read_only"));
    expect(rows.map((r) => r.action)).toEqual(["read_only_on", "read_only_off"]);
    expect(JSON.stringify(rows)).not.toContain(adult.id);
  });

  test("the household folder toggles on its own route", async () => {
    const { owner } = await household();
    const res = await owner.put("/api/notes/admin/vaults/household/read-only", { readOnly: true });
    expect(res.status).toBe(200);
    expect((await json(await owner.get("/api/notes/admin/vaults"))).vaults[0]).toMatchObject({ scope: "household", readOnly: true });
    expect((await json(await owner.put("/api/notes/admin/vaults/household/read-only", { readOnly: false }))).readOnly).toBe(false);
  });

  test("an unknown person id is 404 and creates no folder; a bad id never reaches a path", async () => {
    const { owner } = await household();
    const res = await owner.put("/api/notes/admin/vaults/person/nobody-here/read-only", { readOnly: true });
    expect(res.status).toBe(404); expect((await json(res)).error).toMatch(/person/i);
    expect(existsSync(join(root, "data", "notes", "people", "nobody-here"))).toBe(false);
    const bad = await owner.put("/api/notes/admin/vaults/person/..%2F..%2Fetc/read-only", { readOnly: true });
    expect([400, 404]).toContain(bad.status);
  });

  test("a symlinked marker is a plain 409 with no server path", async () => {
    const { owner, kid } = await household();
    const dir = ensureVault(root, { scope: "person", ownerPersonId: kid.id });
    symlinkSync(join(root, "elsewhere"), join(dir, ".maipai-readonly"));
    expect(lstatSync(join(dir, ".maipai-readonly")).isSymbolicLink()).toBe(true);
    const res = await owner.put(`/api/notes/admin/vaults/person/${kid.id}/read-only`, { readOnly: false });
    expect(res.status).toBe(409);
    const text = JSON.stringify(await json(res));
    expect(text).toMatch(/symbolic link/); expect(text).not.toContain(root);
    writeFileSync(join(root, "x"), "");
  });
});
