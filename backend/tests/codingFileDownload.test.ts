// Code file panel: the download read of a session's workspace file, held to the same gate and folder guard as the view read.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingComputers, codingSessions, people } from "@/db/schema";
import { __setWorkspaceRootForTests, codingWorkspace } from "@/lib/codingShare";
import { setHouseholdSettingValue } from "@/lib/settings";
import { sessionFile } from "@/lib/codingWorkspaceView";
import { TestClient } from "./client";
import { ENV, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>; let client: TestClient; let base = "";
let actor: typeof people.$inferSelect; let ws = ""; let id = "";
beforeEach(async () => {
  rig = startRig(); client = new TestClient(); base = mkdtempSync(join(tmpdir(), "code-dl-")); __setWorkspaceRootForTests(join(base, "coding"));
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  id = ((await (await client.post("/api/code/sessions", { title: "Fix it", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: ENV })).json()) as { id: string }).id;
  ws = codingWorkspace(actor.id, id); mkdirSync(join(ws, "src"), { recursive: true });
  writeFileSync(join(ws, "src", "read me.md"), "# Title\nkey " + "maipai_" + "a1B2".repeat(6) + "\n");
});
afterEach(() => { rig.restore(); __setWorkspaceRootForTests(null); rmSync(base, { recursive: true, force: true }); });

const url = (path: string, session = id) => `/api/code/sessions/${session}/file/download?path=${encodeURIComponent(path)}`;

describe("download a session file", () => {
  test("sends the text as an attachment with credentials removed and nothing cached or sniffed", async () => {
    const res = await client.get(url("src/read me.md"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toBe(`attachment; filename="read me.md"; filename*=UTF-8''read%20me.md`);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
    const text = await res.text();
    expect(text).toContain("# Title");
    expect(text).not.toContain("maipai_a1B2");
  });
  test("a file larger than the view cap still downloads", async () => {
    writeFileSync(join(ws, "big.txt"), "x".repeat(300 * 1024));
    const res = await client.get(url("big.txt"));
    expect(res.status).toBe(200);
    expect((await res.text()).length).toBe(300 * 1024);
  });
  test("refuses a path outside the folder, a link, a binary file and an over-size file", async () => {
    symlinkSync("/etc/hosts", join(ws, "hosts-link"));
    writeFileSync(join(ws, "bin.dat"), Buffer.from([0, 1, 2]));
    writeFileSync(join(ws, "huge.txt"), "x".repeat(6 * 1024 * 1024));
    for (const path of ["../../x", "/etc/hosts", "hosts-link", "bin.dat", "huge.txt"]) {
      const res = await client.get(url(path));
      expect([path, res.status]).toEqual([path, 400]);
    }
  });
  test("signed out, another session id and Coding turned off are refused", async () => {
    expect((await new TestClient().get(url("src/read me.md"))).status).toBe(401);
    expect((await client.get(url("src/read me.md", "csess-nothere"))).status).toBe(404);
    setHouseholdSettingValue("coding.enabled", false);
    expect((await client.get(url("src/read me.md"))).status).toBe(403);
  });
});

describe("git's own records", () => {
  test("neither the view nor the download reads .git, whatever the case or the route to it", async () => {
    mkdirSync(join(ws, ".git")); writeFileSync(join(ws, ".git", "config"), "[remote \"origin\"]\n"); symlinkSync(join(ws, ".git"), join(ws, "records"));
    for (const path of [".git/config", ".GIT/config", "src/../.git/config", "records/config"]) {
      const res = await client.get(url(path));
      expect([path, res.status]).toEqual([path, 400]);
      await expect(sessionFile(actor, id, path)).rejects.toThrow("git's own records");
    }
  });
});

describe("a session on a paired computer", () => {
  test("has no download on this hub", async () => {
    db.insert(codingComputers).values({ id: "pcindigo01", pairedByPersonId: actor.id, keyId: "key-indigo", name: "Indigo Studio", platform: "macos", createdAt: new Date().toISOString(), provenance: "test", hlc: "1:0:fixture01", updatedAt: new Date().toISOString() }).run();
    db.update(codingSessions).set({ environmentId: "cenv-pcindigo01" }).where(eq(codingSessions.id, id)).run();
    const res = await client.get(url("src/read me.md"));
    expect(res.status).toBe(409);
  });
});

describe("where the opened file really is", () => {
  test("names the resolved path when a folder link points elsewhere inside the folder", async () => {
    symlinkSync(join(ws, "src"), join(ws, "alias"));
    expect((await sessionFile(actor, id, "alias/read me.md")).resolved).toBe("src/read me.md");
    expect((await sessionFile(actor, id, "src/read me.md")).resolved).toBe("src/read me.md");
  });
});
