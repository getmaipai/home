// Looking at the files of a session on a paired computer: tree, search, view, download and preview, asked of a fake helper that runs the real
// read-only walk against a real folder. The probes are another person, a taken-back grant, an old helper, and paths that must not leave the folder.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { websocket } from "hono/bun";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { app } from "@/app";
import { db } from "@/db";
import { people, sessions } from "@/db/schema";
import { __resetComputersForTests, computerById, createPairingCode, pairComputer } from "@/lib/codingComputers";
import { grantAccess, liveGrants, revokeAccess } from "@/lib/computerAccess";
import { createComputerCodingAgent } from "@/lib/codingComputerAgent";
import { createCodingSession } from "@/lib/codingSessions";
import { setCodingRuntime } from "@/lib/codingTurns";
import { mintSessionKeyFor } from "@/lib/codingRuntime";
import { folderLook, type FolderAsk } from "../../helper/src/history";
import type { PersonRow } from "@/types";
import { fakeAgent } from "./codingFakes";
import { input, owner, person, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig> | undefined;
let home: ReturnType<typeof Bun.serve> | undefined;
const sockets: WebSocket[] = [];
const temps: string[] = [];
afterEach(() => {
  for (const s of sockets.splice(0)) s.close();
  home?.stop(true); home = undefined;
  rig?.restore();
  __resetComputersForTests();
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

const until = async (check: () => unknown) => { for (let i = 0; i < 1000; i++) { if (check()) return; await new Promise((r) => setTimeout(r, 5)); } throw new Error("timed out"); };
const cookie = (personId: string) => { const token = `t-${crypto.randomUUID()}`; db.insert(sessions).values({ id: token, personId, tokenHash: createHash("sha256").update(token).digest("hex"), createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() }).run(); return `session=${token}`; };
const KEY = ["sk", "ant", "api03", "A1b2C3d4".repeat(5)].join("-");

type Reply = (frame: FolderAsk & { id: string }) => Promise<Record<string, unknown>> | Record<string, unknown>;
async function setup(opts: { protocol?: number; reply?: Reply; level?: "look" | "folders" } = {}) {
  const outside = mkdtempSync(join(tmpdir(), "mph-out-")); temps.push(outside);
  writeFileSync(join(outside, "secret.txt"), "outside\n");
  const dir = mkdtempSync(join(tmpdir(), "mph-look-")); temps.push(dir);
  mkdirSync(join(dir, ".git")); writeFileSync(join(dir, ".git", "config"), "url = https://user:pass@example.com\n");
  mkdirSync(join(dir, "src")); writeFileSync(join(dir, "src", "app.ts"), "export const a = 1;\n");
  writeFileSync(join(dir, ".env"), `ANTHROPIC_API_KEY=${KEY}\n`);
  symlinkSync(join(outside, "secret.txt"), join(dir, "link.txt"));
  symlinkSync(outside, join(dir, "away"));
  symlinkSync(join(dir, ".git"), join(dir, "dotgit"));
  rig = startRig();
  setCodingRuntime({ agent: fakeAgent().agent, sandbox: rig.sandbox.sandbox, computerAgent: createComputerCodingAgent(async (who) => mintSessionKeyFor(who)) });
  const p = owner();
  const paired = pairComputer({ code: createPairingCode(p).code, name: "Studio", platform: "macos" })!;
  home = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req, server) => app.fetch(req, server), websocket });
  const ws = new WebSocket(`ws://127.0.0.1:${home.port}/api/code/computers/channel`, { headers: { "x-api-key": paired.key } } as never);
  sockets.push(ws);
  const frames: Array<Record<string, any>> = [];
  ws.onmessage = async (m) => {
    const frame = JSON.parse(String(m.data));
    frames.push(frame);
    if (frame.t === "folder") ws.send(JSON.stringify({ t: "folder_result", id: frame.id, session_id: frame.session_id, ...(await (opts.reply ?? ((f: FolderAsk) => folderLook(dir, f)))(frame)) }));
  };
  await new Promise<void>((resolve) => { ws.onopen = () => resolve(); });
  ws.send(JSON.stringify({ t: "hello", protocol: opts.protocol ?? 4, folders: ["site"] }));
  await until(() => computerById(paired.computer_id)!.offeredFolders?.length);
  grantAccess(p, computerById(paired.computer_id)!, { person_id: p.id, level: opts.level ?? "folders", folders: ["site"] });
  const s = createCodingSession(p, input({ environment_id: `computer:${paired.computer_id}` }));
  const get = (path: string, who: PersonRow = p) => app.request(`https://localhost/api/code/sessions/${s.id}/${path}`, { headers: { host: "localhost", cookie: cookie(who.id) } }, { server: { requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 1 }) } });
  const file = (path: string, who?: PersonRow) => get(`file?path=${encodeURIComponent(path)}`, who);
  return { p, s, dir, get, file, frames, computerId: paired.computer_id };
}

describe("the files of a session on a paired computer", () => {
  test("the tree, search, view and download read the computer's folder, without .git or links, credentials removed", async () => {
    const { get, file } = await setup();
    const tree = (await (await get("files")).json()) as { entries: { path: string }[] };
    expect(tree.entries.map((e) => e.path)).toEqual(["src", "src/app.ts", ".env"]);
    const found = (await (await get("files/search?q=app")).json()) as { entries: { path: string }[] };
    expect(found.entries.map((e) => e.path)).toEqual(["src/app.ts"]);
    expect(await (await file("src/app.ts")).json()).toEqual({ path: "src/app.ts", resolved: "src/app.ts", content: "export const a = 1;\n" });
    const env = await (await file(".env")).text();
    expect(env).toContain("[credential removed]");
    expect(env).not.toContain(KEY);
    expect(await (await get("file/download?path=.env")).text()).not.toContain(KEY);
  });

  test("a large file still arrives", async () => {
    const { get, dir } = await setup();
    const big = "a line of text\n".repeat(200_000);
    writeFileSync(join(dir, "big.txt"), big);
    const res = await get("file/download?path=big.txt");
    expect(res.status).toBe(200);
    expect((await res.text()).length).toBe(big.length);
  }, 20_000);

  test("a grant that only lets them look still shows the files", async () => {
    const { get } = await setup({ level: "look" });
    expect((await get("files")).status).toBe(200);
  });

  test("no path leaves the folder or reaches git's records", async () => {
    const { file } = await setup();
    for (const path of ["../mph-out/secret.txt", "/etc/hosts", ".git/config", "src/../.git/config", ".GIT/config", "link.txt", "away/secret.txt", "dotgit/config", "nothing.txt"]) {
      const res = await file(path);
      expect([path, res.status]).toEqual([path, 400]);
      const body = await res.text();
      expect(body).not.toContain("outside");
      expect(body).not.toContain("user:pass");
    }
  });

  test("another person sees none of it, even an admin with a grant of their own on that folder", async () => {
    const { p, get, file, computerId, frames } = await setup();
    const other = person("admin");
    grantAccess(p, computerById(computerId)!, { person_id: other.id, level: "folders", folders: ["site"] });
    for (const res of [await get("files", other), await get("files/search?q=app", other), await file("src/app.ts", other), await get("file/download?path=src/app.ts", other)]) expect(res.status).toBe(404);
    expect(frames.filter((f) => f.t === "folder")).toHaveLength(0);
  });

  test("taking the grant back, or the person becoming a child, stops the looking", async () => {
    const { p, file, computerId, frames } = await setup();
    db.update(people).set({ role: "child" }).where(eq(people.id, p.id)).run();
    expect((await file("src/app.ts")).status).not.toBe(200);
    db.update(people).set({ role: "owner" }).where(eq(people.id, p.id)).run();
    revokeAccess(p, computerId, liveGrants(computerId).at(-1)!.id);
    expect((await file("src/app.ts")).status).not.toBe(200);
    expect(frames.filter((f) => f.t === "folder")).toHaveLength(0);
  });

  test("a helper that is too old is never asked", async () => {
    const { get, frames } = await setup({ protocol: 3 });
    const res = await get("files");
    expect(res.status).toBe(409);
    expect(await res.text()).toContain("too old");
    expect(frames.filter((f) => f.t === "folder")).toHaveLength(0);
  });

  test("what a computer answers is fenced again on the hub", async () => {
    const { get, file } = await setup({ reply: (f) => f.op === "list" ? { ok: true, entries: [{ path: "../x", kind: "file" }, { path: "/etc/x", kind: "file" }, { path: ".git/config", kind: "file" }, { path: "ok.txt", kind: "file", name: "lie" }] } : { ok: true, data: Buffer.from("x").toString("base64"), resolved: ".git/config" } });
    expect(await (await get("files")).json()).toEqual({ entries: [{ path: "ok.txt", name: "ok.txt", depth: 0, kind: "file" }], truncated: false });
    expect((await file("ok.txt")).status).toBe(400);
  });
});
