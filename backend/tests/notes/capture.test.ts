import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { db, sqlite } from "@/db";
import { notes, people, toolAudit, toolUndo } from "@/db/schema";
import { resetDb } from "../reset-db";
import { setNotesDataRootForTests } from "@/lib/notes/vault";
import { notesToolsFor, runNotesTool } from "@/lib/notes/tools";
import { runUndo } from "@/lib/toolUndo";
import { resolveTurnBudget, withTurnToolGates } from "@/lib/turnMachine/budget";
import { budgetWithTurnToolGates } from "@/lib/turnMachine/toolGates";
import { createBenchPeople } from "../../scripts/bench/conversationRunner";

let root = "";
const now = new Date().toISOString();
const today = new Date().toISOString().slice(0, 10);
const person = (id: string, role: string) => ({ id, displayName: id, nickname: null, bio: null, accent: null, birthdate: null, role, avatarSeed: id, source: "local", localOnly: false, createdAt: now, updatedAt: now, deletedAt: null, hlc: "1:0:test", enabled: true, guestExpiresAt: null, controls: null, memorializedAt: null });
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "notes-capture-")); setNotesDataRootForTests(root); resetDb();
  sqlite.exec("DELETE FROM note_chunks_fts; DELETE FROM note_chunks; DELETE FROM note_links; DELETE FROM note_embeddings; DELETE FROM note_proposals; DELETE FROM notes;");
  db.insert(people).values([person("adult", "adult"), person("child", "child")] as never).run();
});
afterEach(() => { setNotesDataRootForTests(null); rmSync(root, { recursive: true, force: true }); });
const call = (actor: { id: string; role: string }, args: Record<string, unknown>) => runNotesTool({ actor: actor as never, tool: "notes_capture", args, callId: "test", turnId: "turn", surface: "chat" });
const text = (r: Awaited<ReturnType<typeof call>>) => r.result?.reply?.text ?? "";
const dir = () => join(root, "data", "notes", "people", "adult");
const fileOf = (path: string) => readFileSync(join(dir(), path), "utf8");
const lastUndo = () => db.select().from(toolUndo).all().at(-1)!;

describe("notes_capture", () => {
  test("items become one dated checklist note, in order", async () => {
    const out = await call(person("adult", "adult"), { topic: "garage", items: ["sweep floor", "  ", "buy bulbs", "call Sam"] });
    expect(text(out)).toContain("Saved");
    const row = db.select().from(notes).all().filter((n) => n.ownerPersonId === "adult");
    expect(row.length).toBe(1);
    expect(row[0]!.title).toBe(`Checklist ${today} garage`);
    const body = fileOf(row[0]!.path);
    expect(body).toContain("- [ ] sweep floor\n- [ ] buy bulbs\n- [ ] call Sam");
    expect(body).not.toContain("- [ ] \n");
  });
  test("no items is refused with a plain message and writes nothing", async () => {
    for (const args of [{ items: [] }, { items: ["", "  "] }, {}, { kind: "journal", entry: "  " }]) {
      const out = await call(person("adult", "adult"), args as never);
      expect(text(out).toLowerCase()).toContain("nothing to save");
    }
    expect(db.select().from(notes).all().length).toBe(0);
  });
  test("journal creates the running note, then a second call adds a second dated section", async () => {
    const actor = person("adult", "adult");
    await call(actor, { kind: "journal", entry: "Good walk by the lake." });
    const path = db.select().from(notes).get()!.path; const first = fileOf(path);
    expect(first).toContain(`## ${today}\n\nGood walk by the lake.`);
    await call(actor, { kind: "journal", entry: "Finished the shelf." });
    const second = fileOf(path);
    expect(second.startsWith(first.trimEnd())).toBe(true);
    expect(second).toContain("Finished the shelf.");
    expect(second.match(new RegExp(`## ${today}`, "g"))!.length).toBe(2);
    expect(db.select().from(notes).all().length).toBe(1);
  });
  test("gratitude and maintenance_log keep separate running notes", async () => {
    const actor = person("adult", "adult");
    await call(actor, { kind: "gratitude", entry: "Thankful for tea." });
    await call(actor, { kind: "maintenance_log", entry: "Replaced the furnace filter." });
    const titles = db.select().from(notes).all().map((n) => n.title).sort();
    expect(titles).toEqual(["Gratitude", "Maintenance log"]);
    expect((await call(actor, { kind: "nonsense", entry: "x" })).result?.reply?.text).toContain("journal, gratitude or maintenance_log");
  });
  test("undo of a capture removes it; undo of a running-note append restores the earlier text", async () => {
    const actor = person("adult", "adult");
    await call(actor, { items: ["one"] });
    const path = db.select().from(notes).get()!.path;
    expect(runUndo(actor as never, lastUndo().id).ok).toBe(true);
    expect(existsSync(join(dir(), path))).toBe(false);
    await call(actor, { kind: "journal", entry: "first" });
    const jp = db.select().from(notes).get()!.path; const before = fileOf(jp);
    await call(actor, { kind: "journal", entry: "second" });
    expect(runUndo(actor as never, lastUndo().id).ok).toBe(true);
    expect(fileOf(jp)).toBe(before);
  });
  test("audit rows say capture", async () => {
    await call(person("adult", "adult"), { items: ["one"] });
    await call(person("adult", "adult"), { kind: "journal", entry: "a" });
    await call(person("adult", "adult"), { kind: "journal", entry: "b" });
    const rows = db.select().from(toolAudit).all().filter((r) => r.tool === "notes");
    expect(rows.map((r) => r.action)).toEqual(["capture", "capture", "capture"]);
    expect(db.select().from(toolUndo).all().map((r) => r.action)).toEqual(["capture", "capture", "capture"]);
  });
  test("child band gets no notes tool and no offer", async () => {
    expect(notesToolsFor(person("child", "child") as never)).toEqual([]);
    const people2 = createBenchPeople();
    const gated = await budgetWithTurnToolGates({
      budget: withTurnToolGates(resolveTurnBudget("qwen3-8b-instruct-q4-k-m", "child"), false), actor: people2.child, band: "child", surface: "chat", surfaceClass: "written", spoken: false, temporary: false, bare: false, ephemeral: false,
      text: "save it, that was my brain dump", musicEditAvailable: () => false,
    } as never);
    expect(gated.budget.tools_offered).not.toContain("notes_capture");
  });
  test("save it, gratitude and maintenance log offer the tool to an adult", async () => {
    const people2 = createBenchPeople();
    for (const t of ["ok save it", "a gratitude entry please", "add to my maintenance log"]) {
      const gated = await budgetWithTurnToolGates({
        budget: withTurnToolGates(resolveTurnBudget("qwen3-8b-instruct-q4-k-m", "adult"), false), actor: people2.owner, band: "adult", surface: "chat", surfaceClass: "written", spoken: false, temporary: false, bare: false, ephemeral: false,
        text: t, musicEditAvailable: () => false,
      } as never);
      expect(gated.budget.tools_offered).toContain("notes_capture");
    }
  });
  test("a household capture is refused without household write access, allowed for an admin", async () => {
    const out = await call(person("adult", "adult"), { items: ["one"], vault: "household" });
    expect(text(out).toLowerCase()).toContain("refused"); expect(db.select().from(notes).all().length).toBe(0);
    db.insert(people).values(person("boss", "admin") as never).run();
    expect(text(await call(person("boss", "admin"), { items: ["one"], vault: "household" }))).toContain("Saved");
  });
});
