import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { noteProposals, people, toolAudit, toolUndo } from "@/db/schema";
import type { PersonRow } from "@/types";
import { createApiKey } from "@/lib/apiKeys";
import { runUndo } from "@/lib/toolUndo";
import { notesToolsFor, runNotesTool } from "@/lib/notes/tools";
import { proposeNoteEdit, PENDING_PER_AUTHOR_MAX } from "@/lib/notes/proposals";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { storeRobotCredential } from "@/lib/robotCredentials";
import { setNotesDataRootForTests, setVaultReadOnly, vaultPath } from "@/lib/notes/vault";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";

let root = "";
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "notes-proposals-")); setNotesDataRootForTests(root); sqlite.exec("DELETE FROM note_proposals"); resetDb(); });
afterEach(() => { setNotesDataRootForTests(null); rmSync(root, { recursive: true, force: true }); });
const json = async (res: Response) => (await res.json()) as any;
function seed(scope: "person" | "household", owner: string | null, path: string, title: string, body: string) {
  const file = vaultPath(root, { scope, ownerPersonId: owner }, path); mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, `---\nid: ${path}-id\ntitle: ${title}\nchild_disclosure: teen_ok\n---\n${body}\n`);
}
const fileOf = (scope: "person" | "household", owner: string | null, path: string) => readFileSync(vaultPath(root, { scope, ownerPersonId: owner }, path), "utf8");
async function household() {
  const owner = new TestClient();
  const setup = await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const ownerId = ((await setup.json()) as { person: { id: string } }).person.id;
  const adult = (await (await owner.post("/api/people", { displayName: "Pat", role: "adult", secret: "0000" })).json()) as { id: string };
  const adultClient = new TestClient(); await adultClient.post("/api/auth/verify-secret", { personId: adult.id, secret: "0000" });
  const kid = (await (await owner.post("/api/people", { displayName: "Nova", role: "child" })).json()) as { id: string };
  const kidClient = new TestClient(); await kidClient.post("/api/auth/select", { personId: kid.id });
  return { owner, ownerId, adultClient, adultId: adult.id, kidClient, kidId: kid.id };
}
const row = (id: string) => db.select().from(people).where(eq(people.id, id)).get()! as PersonRow;
const idOf = async (c: TestClient, title: string) => (await json(await c.get("/api/notes"))).notes.find((n: any) => n.title === title).id as string;
const propose = (id: string, args: Record<string, unknown>, turnId = "turn-1") => runNotesTool({ actor: row(id), tool: "notes_propose_edit", args, callId: "c", turnId, surface: "chat" });
const text = (o: Awaited<ReturnType<typeof propose>>) => o.result?.reply?.text ?? "";
const pending = () => db.select().from(noteProposals).all();
const git = (dir: string, ...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: dir }).stdout.toString().trim();

describe("notes review queue", () => {
  test("the tool stores one pending proposal against the file hash and never touches the note", async () => {
    const { owner, ownerId } = await household(); seed("person", ownerId, "tea.md", "Tea", "green tea");
    await idOf(owner, "Tea"); const before = fileOf("person", ownerId, "tea.md");
    const out = await propose(ownerId, { ref: "Tea", new_body: "black tea", summary: "Switch the tea" });
    expect(text(out)).toContain("Nothing was changed");
    expect(fileOf("person", ownerId, "tea.md")).toBe(before);
    const rows = pending(); expect(rows.length).toBe(1);
    expect(rows[0]!.status).toBe("pending"); expect(rows[0]!.patch).toBe("black tea"); expect(rows[0]!.proposerTurnId).toBe("turn-1");
    expect(rows[0]!.baseHash).toMatch(/^[0-9a-f]{64}$/); expect(rows[0]!.summary).toBe("Switch the tea");
    expect(db.select().from(toolAudit).all().some((a) => a.action === "propose")).toBe(true);
  });
  test("accept applies once with a commit, an undo receipt and an audit row; a second accept changes nothing", async () => {
    const { owner, ownerId } = await household(); seed("person", ownerId, "tea.md", "Tea", "green tea");
    await idOf(owner, "Tea"); await propose(ownerId, { ref: "Tea", new_body: "black tea", summary: "s" });
    const list = await json(await owner.get("/api/notes/proposals"));
    expect(list.proposals.length).toBe(1);
    expect(list.proposals[0]).toMatchObject({ note_title: "Tea", current_body: "green tea", proposed_body: "black tea", can_accept: true, changed: false });
    const dir = vaultPath(root, { scope: "person", ownerPersonId: ownerId }, "");
    const commits = git(dir, "rev-list", "--count", "HEAD"); const undos = db.select().from(toolUndo).all().length; const audits = db.select().from(toolAudit).all().length;
    const res = await owner.post(`/api/notes/proposals/${list.proposals[0].id}/accept`, {});
    expect(res.status).toBe(200);
    expect(fileOf("person", ownerId, "tea.md")).toContain("black tea"); expect(fileOf("person", ownerId, "tea.md")).toContain("title: Tea");
    expect(Number(git(dir, "rev-list", "--count", "HEAD"))).toBe(Number(commits) + 1);
    expect(db.select().from(toolUndo).all().length).toBe(undos + 1); expect(db.select().from(toolAudit).all().length).toBeGreaterThan(audits);
    expect(pending()[0]!.status).toBe("accepted");
    const again = await owner.post(`/api/notes/proposals/${list.proposals[0].id}/accept`, {});
    expect(again.status).toBe(409);
    expect(Number(git(dir, "rev-list", "--count", "HEAD"))).toBe(Number(commits) + 1);
    expect((await json(await owner.get("/api/notes/proposals"))).proposals).toEqual([]);
  });
  test("a note changed after the proposal makes accept answer 409, mark it stale and write nothing", async () => {
    const { owner, ownerId } = await household(); seed("person", ownerId, "tea.md", "Tea", "green tea");
    await idOf(owner, "Tea"); await propose(ownerId, { ref: "Tea", new_body: "black tea", summary: "s" });
    seed("person", ownerId, "tea.md", "Tea", "changed elsewhere");
    const list = await json(await owner.get("/api/notes/proposals")); expect(list.proposals[0].changed).toBe(true); expect(list.proposals[0].can_accept).toBe(false);
    const res = await owner.post(`/api/notes/proposals/${list.proposals[0].id}/accept`, {});
    expect(res.status).toBe(409); expect((await json(res)).error).toContain("changed");
    expect(pending()[0]!.status).toBe("stale"); expect(fileOf("person", ownerId, "tea.md")).toContain("changed elsewhere");
  });
  test("reject marks it rejected and leaves the note alone; a second reject is 409", async () => {
    const { owner, ownerId } = await household(); seed("person", ownerId, "tea.md", "Tea", "green tea");
    await idOf(owner, "Tea"); await propose(ownerId, { ref: "Tea", new_body: "black tea", summary: "s" });
    const id = pending()[0]!.id; const before = fileOf("person", ownerId, "tea.md");
    expect((await owner.post(`/api/notes/proposals/${id}/reject`, {})).status).toBe(200);
    expect(pending()[0]!.status).toBe("rejected"); expect(pending()[0]!.decidedAt).toBeTruthy(); expect(fileOf("person", ownerId, "tea.md")).toBe(before);
    expect((await owner.post(`/api/notes/proposals/${id}/reject`, {})).status).toBe(409);
    expect((await owner.post(`/api/notes/proposals/${id}/accept`, {})).status).toBe(409);
  });
  test("another person's proposal is a 404 on list, accept and reject", async () => {
    const { owner, ownerId, adultClient } = await household(); seed("person", ownerId, "tea.md", "Tea", "green tea");
    await idOf(owner, "Tea"); await propose(ownerId, { ref: "Tea", new_body: "black tea", summary: "s" }); const id = pending()[0]!.id;
    expect((await json(await adultClient.get("/api/notes/proposals"))).proposals).toEqual([]);
    expect((await adultClient.post(`/api/notes/proposals/${id}/accept`, {})).status).toBe(404);
    expect((await adultClient.post(`/api/notes/proposals/${id}/reject`, {})).status).toBe(404);
    expect(fileOf("person", ownerId, "tea.md")).toContain("green tea");
  });
  test("a non-admin adult can propose on a household note but cannot accept it; an admin can", async () => {
    const { owner, ownerId, adultClient, adultId } = await household(); seed("household", null, "rules.md", "House rules", "shoes off");
    await idOf(owner, "House rules");
    const out = await propose(adultId, { ref: "House rules", new_body: "shoes off, hats off", summary: "Add hats" });
    expect(text(out)).toContain("admin"); expect(fileOf("household", null, "rules.md")).toContain("shoes off\n");
    const id = pending()[0]!.id;
    const mine = await json(await adultClient.get("/api/notes/proposals")); expect(mine.proposals[0].can_accept).toBe(false);
    const denied = await adultClient.post(`/api/notes/proposals/${id}/accept`, {}); expect(denied.status).toBe(403);
    expect(fileOf("household", null, "rules.md")).not.toContain("hats");
    const adminList = await json(await owner.get("/api/notes/proposals")); expect(adminList.proposals.length).toBe(1); expect(adminList.proposals[0].author_name).toBe("Pat");
    expect((await owner.post(`/api/notes/proposals/${id}/accept`, {})).status).toBe(200);
    expect(fileOf("household", null, "rules.md")).toContain("hats off");
  });
  test("a read-only vault refuses the proposal", async () => {
    const { owner, ownerId } = await household(); seed("person", ownerId, "tea.md", "Tea", "green tea"); await idOf(owner, "Tea");
    setVaultReadOnly(root, { scope: "person", ownerPersonId: ownerId }, true);
    expect(text(await propose(ownerId, { ref: "Tea", new_body: "black tea", summary: "s" }))).toContain("read-only"); expect(pending()).toEqual([]);
  });
  test("a child gets no tool and a forced call stores nothing", async () => {
    const { ownerId, kidId } = await household(); seed("household", null, "rules.md", "House rules", "shoes off");
    expect(notesToolsFor(row(kidId) as never)).toEqual([]);
    expect(notesToolsFor(row(ownerId) as never).map((t) => t.id)).toContain("notes_propose_edit");
    expect(text(await propose(kidId, { ref: "House rules", new_body: "x", summary: "s" }))).toContain("not available"); expect(pending()).toEqual([]);
  });
  test("a notes-scoped API key cannot list, accept or reject", async () => {
    const { owner, ownerId } = await household(); seed("person", ownerId, "tea.md", "Tea", "green tea");
    await idOf(owner, "Tea"); await propose(ownerId, { ref: "Tea", new_body: "black tea", summary: "s" }); const id = pending()[0]!.id;
    const key = createApiKey(row(ownerId), { name: "Agent", scopes: ["notes"], expires_in_days: 30 }).secret;
    const anon = new TestClient(); const headers = { Authorization: `Bearer ${key}` };
    expect([401, 403]).toContain((await anon.get("/api/notes/proposals", headers)).status);
    expect([401, 403]).toContain((await anon.post(`/api/notes/proposals/${id}/accept`, {}, headers)).status);
    expect([401, 403]).toContain((await anon.post(`/api/notes/proposals/${id}/reject`, {}, headers)).status);
    expect(pending()[0]!.status).toBe("pending"); expect((await new TestClient().get("/api/notes/proposals")).status).toBe(401);
  });
  test("a body over 64 KB or an empty one stores nothing", async () => {
    const { owner, ownerId } = await household(); seed("person", ownerId, "tea.md", "Tea", "green tea"); await idOf(owner, "Tea");
    expect(text(await propose(ownerId, { ref: "Tea", new_body: "b".repeat(64 * 1024 + 1), summary: "s" }))).toContain("64 KB");
    expect(text(await propose(ownerId, { ref: "Tea", new_body: "  ", summary: "s" }))).toContain("empty");
    expect(text(await propose(ownerId, { ref: "Tea", new_body: "black tea", summary: " " }))).toContain("summary");
    expect(text(await propose(ownerId, { ref: "Nothing here", new_body: "x", summary: "s" }))).toContain("not found");
    expect(pending()).toEqual([]);
    expect(text(await propose(ownerId, { ref: "Tea", new_body: "b".repeat(64 * 1024), summary: "s" }))).toContain("Suggested"); expect(pending().length).toBe(1);
  });
  test("undo of the propose turn withdraws a pending proposal and leaves the note alone", async () => {
    const { owner, ownerId } = await household(); seed("person", ownerId, "tea.md", "Tea", "green tea"); await idOf(owner, "Tea");
    await propose(ownerId, { ref: "Tea", new_body: "black tea", summary: "s" });
    const undo = db.select().from(toolUndo).all().at(-1)!; expect(undo.inverseJson).toContain("note_proposal");
    expect(runUndo(row(ownerId), undo.id).ok).toBe(true);
    expect(pending()).toEqual([]); expect(fileOf("person", ownerId, "tea.md")).toContain("green tea");
  });
  test("the 21st pending proposal from one author is refused in plain words and stores nothing", async () => {
    const { owner, ownerId } = await household(); seed("person", ownerId, "tea.md", "Tea", "green tea"); await idOf(owner, "Tea");
    for (let i = 0; i < PENDING_PER_AUTHOR_MAX; i++) expect(text(await propose(ownerId, { ref: "Tea", new_body: `black tea ${i}`, summary: "s" }))).toContain("Suggested");
    const refused = text(await propose(ownerId, { ref: "Tea", new_body: "one more", summary: "s" }));
    expect(refused).toContain("Nothing proposed"); expect(refused).toContain("Accept or reject"); expect(pending().length).toBe(PENDING_PER_AUTHOR_MAX);
    db.update(noteProposals).set({ status: "rejected" }).where(eq(noteProposals.id, pending()[0]!.id)).run();
    expect(text(await propose(ownerId, { ref: "Tea", new_body: "fits again", summary: "s" }))).toContain("Suggested");
  });
  test("undo of an accepted or a rejected proposal leaves the row as it is", async () => {
    const { owner, ownerId } = await household(); seed("person", ownerId, "tea.md", "Tea", "green tea"); await idOf(owner, "Tea");
    await propose(ownerId, { ref: "Tea", new_body: "black tea", summary: "a" }, "t-a"); await propose(ownerId, { ref: "Tea", new_body: "oolong", summary: "r" }, "t-r");
    const [a, r] = pending(); const undos = db.select().from(toolUndo).all().filter((u) => u.inverseJson.includes("note_proposal"));
    db.update(noteProposals).set({ status: "accepted" }).where(eq(noteProposals.id, a!.id)).run(); db.update(noteProposals).set({ status: "rejected" }).where(eq(noteProposals.id, r!.id)).run();
    for (const u of undos) expect(runUndo(row(ownerId), u.id).ok).toBe(false);
    expect(pending().map((p) => p.status).sort()).toEqual(["accepted", "rejected"]);
  });
  test("a stale proposal's undo says to reject it from Suggestions, and the row stays", async () => {
    const { owner, ownerId } = await household(); seed("person", ownerId, "tea.md", "Tea", "green tea"); await idOf(owner, "Tea");
    await propose(ownerId, { ref: "Tea", new_body: "black tea", summary: "s" });
    seed("person", ownerId, "tea.md", "Tea", "changed elsewhere");
    expect((await owner.post(`/api/notes/proposals/${pending()[0]!.id}/accept`, {})).status).toBe(409);
    const undo = db.select().from(toolUndo).all().filter((u) => u.inverseJson.includes("note_proposal")).at(-1)!;
    const result = runUndo(row(ownerId), undo.id); expect(result.ok).toBe(false);
    expect((result as { error: string }).error).toContain("Reject it from Suggestions"); expect(pending()[0]!.status).toBe("stale");
  });
  test("a robot device session gets 403 on every proposals route", async () => {
    const { owner, ownerId } = await household(); seed("person", ownerId, "tea.md", "Tea", "green tea"); await idOf(owner, "Tea");
    await propose(ownerId, { ref: "Tea", new_body: "black tea", summary: "s" }); const id = pending()[0]!.id;
    const { token, deviceId } = issueDeviceToken(ownerId, "robot", "Reachy"); storeRobotCredential(deviceId, "test-host", "pollen", "test-password"); const robot = new TestClient(); expect((await robot.post("/api/auth/devices/redeem", { token })).status).toBe(200);
    expect((await robot.get("/api/notes/proposals")).status).toBe(403);
    expect((await robot.post(`/api/notes/proposals/${id}/accept`, {})).status).toBe(403);
    expect((await robot.post(`/api/notes/proposals/${id}/reject`, {})).status).toBe(403);
    expect(pending()[0]!.status).toBe("pending");
  });
  test("proposeNoteEdit itself refuses a child, a teen without the switch and a guest", async () => {
    const { owner, kidId } = await household(); seed("household", null, "rules.md", "House rules", "shoes off"); await idOf(owner, "House rules");
    const teen = (await json(await owner.post("/api/people", { displayName: "Tess", role: "teen" }))).id as string;
    const guestRes = await owner.post("/api/people", { displayName: "Gus", role: "guest" }); const guest = guestRes.ok ? (await json(guestRes)).id as string : null;
    for (const id of [kidId, teen, ...(guest ? [guest] : [])]) {
      expect(proposeNoteEdit({ actor: row(id), args: { ref: "House rules", new_body: "x", summary: "s" }, turnId: "t" })).toContain("not available");
    }
    expect(pending()).toEqual([]);
  });
});
