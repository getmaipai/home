import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setNotesDataRootForTests } from "@/lib/notes/vault";
import { projectsRootFor } from "@/lib/codingImportRoots";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";

let root = ""; let coding = ""; let saved: string | undefined;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "notes-iroute-")); coding = mkdtempSync(join(tmpdir(), "notes-iroute-code-")); saved = process.env.MAIPAI_CODING_ROOT; process.env.MAIPAI_CODING_ROOT = coding; setNotesDataRootForTests(root); resetDb(); });
afterEach(() => { setNotesDataRootForTests(null); if (saved === undefined) delete process.env.MAIPAI_CODING_ROOT; else process.env.MAIPAI_CODING_ROOT = saved; rmSync(root, { recursive: true, force: true }); rmSync(coding, { recursive: true, force: true }); });
const json = async (res: Response) => (await res.json()) as any;

describe("POST /api/notes/import", () => {
  test("signed out 401, a child 403 with a plain message, an adult imports", async () => {
    expect((await new TestClient().post("/api/notes/import", { source: "x", scope: "person" })).status).toBe(401);
    const owner = new TestClient();
    const setup = await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const ownerId = ((await setup.json()) as { person: { id: string } }).person.id;
    const kid = (await (await owner.post("/api/people", { displayName: "Nova", role: "child" })).json()) as { id: string };
    const kidClient = new TestClient(); await kidClient.post("/api/auth/select", { personId: kid.id });
    const refused = await kidClient.post("/api/notes/import", { source: "x", scope: "person" });
    expect(refused.status).toBe(403); expect((await json(refused)).error).toContain("adult");
    mkdirSync(join(projectsRootFor(ownerId), "vault"), { recursive: true }); writeFileSync(join(projectsRootFor(ownerId), "vault", "a.md"), "routeneedle");
    const ok = await owner.post("/api/notes/import", { source: "vault", scope: "person" });
    expect(ok.status).toBe(200); const body = await json(ok); expect(body.imported).toBe(1); expect(body.undo_id).toBeTruthy();
    expect((await owner.post("/api/notes/import", { source: "../vault", scope: "person" })).status).toBe(400);
  });
});
