// Code file panel: a name search over the session's whole folder, held to the same gate and folder guard as the tree.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { __setWorkspaceRootForTests, codingWorkspace } from "@/lib/codingShare";
import { setHouseholdSettingValue } from "@/lib/settings";
import { sessionFileSearch } from "@/lib/codingWorkspaceView";
import { TestClient } from "./client";
import { ENV, person, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>; let client: TestClient; let base = "";
let actor: typeof people.$inferSelect; let ws = ""; let id = "";
beforeEach(async () => {
  rig = startRig(); client = new TestClient(); base = mkdtempSync(join(tmpdir(), "code-find-")); __setWorkspaceRootForTests(join(base, "coding"));
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  id = ((await (await client.post("/api/code/sessions", { title: "Fix it", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: ENV })).json()) as { id: string }).id;
  ws = codingWorkspace(actor.id, id); mkdirSync(join(ws, "src"), { recursive: true });
});
afterEach(() => { rig.restore(); __setWorkspaceRootForTests(null); rmSync(base, { recursive: true, force: true }); });

const find = (q: string, session = id) => client.get(`/api/code/sessions/${session}/files/search?q=${encodeURIComponent(q)}`);
const paths = async (q: string) => ((await (await find(q)).json()) as { entries: { path: string }[] }).entries.map((e) => e.path);

describe("search the whole folder by name", () => {
  test("finds a file past the tree's entry and depth caps, without regard to case", async () => {
    for (let i = 0; i < 1600; i++) writeFileSync(join(ws, `a${String(i).padStart(4, "0")}.txt`), "x");
    const deep = join(ws, "src", "1", "2", "3", "4", "5", "6", "7", "8", "9"); mkdirSync(deep, { recursive: true });
    writeFileSync(join(deep, "Needle.ts"), "x");
    expect(await paths("needle")).toEqual(["src/1/2/3/4/5/6/7/8/9/Needle.ts"]);
    expect(await paths("A1599")).toEqual(["a1599.txt"]);
  });
  test("caps the result and says so", async () => {
    for (let i = 0; i < 260; i++) writeFileSync(join(ws, `hit${i}.txt`), "x");
    const body = await (await find("hit")).json() as { entries: unknown[]; truncated: boolean };
    expect(body.entries.length).toBe(200);
    expect(body.truncated).toBe(true);
  });
  test("leaves out .git in any case, and never follows or lists a link", async () => {
    mkdirSync(join(ws, ".git")); writeFileSync(join(ws, ".git", "secret.txt"), "x");
    mkdirSync(join(ws, "src", ".GIT")); writeFileSync(join(ws, "src", ".GIT", "secret2.txt"), "x");
    mkdirSync(join(base, "outside")); writeFileSync(join(base, "outside", "secret3.txt"), "x");
    symlinkSync(join(base, "outside"), join(ws, "out")); symlinkSync(join(base, "outside", "secret3.txt"), join(ws, "secret4.txt"));
    symlinkSync(join(ws, ".git"), join(ws, "records"));
    expect(await paths("secret")).toEqual([]);
    expect(await paths("..")).toEqual([]);
    expect(await paths("/etc/hosts")).toEqual([]);
  });
  test("another session id, signed out, Coding off and a child without Coding are refused", async () => {
    expect((await find("a", "csess-nothere")).status).toBe(404);
    expect((await new TestClient().get(`/api/code/sessions/${id}/files/search?q=a`)).status).toBe(401);
    await expect(sessionFileSearch(person("child"), id, "a")).rejects.toThrow("not allowed");
    setHouseholdSettingValue("coding.enabled", false);
    expect((await find("a")).status).toBe(403);
  });
});
