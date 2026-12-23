import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { db, sqlite } from "@/db";
import { notes, people, toolUndo } from "@/db/schema";
import { resetDb } from "../reset-db";
import { setNotesDataRootForTests } from "@/lib/notes/vault";
import { runUndo } from "@/lib/toolUndo";
import { CAPTURE_IDLE_MS, CAPTURE_MAX_ITEMS, CAPTURE_MAX_TURNS, __resetCaptureSessionsForTests, captureSessionOf, decideCapture, runCapture } from "@/lib/notes/captureSession";
import { handleCaptureTurn } from "@/lib/notes/captureTurn";

let root = "";
const now = new Date().toISOString();
const person = (id: string, role: string) => ({ id, displayName: id, nickname: null, bio: null, accent: null, birthdate: null, role, avatarSeed: id, source: "local", localOnly: false, createdAt: now, updatedAt: now, deletedAt: null, hlc: "1:0:test", enabled: true, guestExpiresAt: null, controls: null, memorializedAt: null });
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "notes-session-")); setNotesDataRootForTests(root); resetDb(); __resetCaptureSessionsForTests();
  sqlite.exec("DELETE FROM note_chunks_fts; DELETE FROM note_chunks; DELETE FROM note_links; DELETE FROM note_embeddings; DELETE FROM note_proposals; DELETE FROM notes;");
  db.insert(people).values([person("adult", "adult"), person("child", "child")] as never).run();
});
afterEach(() => { setNotesDataRootForTests(null); rmSync(root, { recursive: true, force: true }); });
const adult = () => db.select().from(people).all().find((p) => p.id === "adult")!;
const child = () => db.select().from(people).all().find((p) => p.id === "child")!;
const say = (text: string, who = adult(), band = "adult", conversationId = "c1") => handleCaptureTurn({ conversationId, actor: who, band, text, turnId: "turn", surface: "chat" });
const noteRows = () => db.select().from(notes).all();

describe("capture sessions", () => {
  test("open, add across turns, save writes one checklist", async () => {
    expect(await say("let me brain dump")).toContain("Brain dump started");
    expect(await say("buy milk, call Sam")).toBe("2 items so far.");
    expect(await say("- sweep floor\n- pay rent")).toBe("4 items so far.");
    expect(noteRows().length).toBe(0);
    const out = await say("save it");
    expect(out).toContain("Saved Checklist");
    expect(out).toContain("(4 items)");
    const rows = noteRows();
    expect(rows.length).toBe(1);
    expect(captureSessionOf("c1")).toBeUndefined();
    const { readFileSync } = await import("node:fs");
    const file = readFileSync(join(root, "data", "notes", "people", "adult", rows[0]!.path), "utf8");
    expect(file).toContain("- [ ] buy milk\n- [ ] call Sam\n- [ ] sweep floor\n- [ ] pay rent");
  });
  test("cancel writes nothing and ends the session", async () => {
    await say("I want to dump my to-dos"); await say("a, b");
    expect(await say("never mind")).toContain("cancelled");
    expect(noteRows().length).toBe(0); expect(captureSessionOf("c1")).toBeUndefined();
    expect(await say("save it")).toBeNull();
  });
  test("saving an empty draft keeps the session open", async () => {
    await say("brain dump");
    expect(await say("done")).toContain("Nothing to save");
    expect(captureSessionOf("c1")).toBeDefined();
  });
  test("a minor cannot open one, and other talk is an ordinary turn", async () => {
    expect(await say("brain dump", child(), "child")).toBeNull();
    expect(await say("brain dump", adult(), "teen")).toBeNull();
    expect(captureSessionOf("c1")).toBeUndefined();
    expect(await say("what is the weather")).toBeNull();
  });
  test("another person in the same chat does not touch the draft", async () => {
    await say("brain dump"); await say("one");
    expect(await say("save it", child(), "child")).toBeNull();
    expect(captureSessionOf("c1")!.items).toEqual(["one"]);
  });
  test("item bound at 100", async () => {
    await say("brain dump");
    await say(Array.from({ length: 98 }, (_, i) => `item ${i}`).join("\n"));
    const out = await say("x1, x2, x3, x4");
    expect(out).toContain("100 items so far"); expect(out).toContain("2 did not fit");
    expect(captureSessionOf("c1")!.items.length).toBe(CAPTURE_MAX_ITEMS);
  });
  test("turn bound keeps the draft saveable", async () => {
    await say("brain dump");
    for (let i = 0; i <= CAPTURE_MAX_TURNS; i++) await say(`item ${i}`);
    expect(await say("more")).toContain("message limit");
    expect(await say("save it")).toContain("Saved Checklist");
  });
  test("an idle session expires with a plain message", async () => {
    const t0 = Date.now();
    const d = decideCapture({ conversationId: "c1", actor: adult(), band: "adult", text: "brain dump", now: t0 });
    expect(d).toEqual({ kind: "open" });
    await runCapture({ decision: d!, conversationId: "c1", actor: adult(), text: "", now: t0, save: async () => ({ ok: true, text: "" }) });
    expect(decideCapture({ conversationId: "c1", actor: adult(), band: "adult", text: "save it", now: t0 + CAPTURE_IDLE_MS + 1 })).toEqual({ kind: "expired" });
    expect(decideCapture({ conversationId: "c1", actor: adult(), band: "adult", text: "hello", now: t0 + CAPTURE_IDLE_MS + 1 })).toBeNull();
    expect(captureSessionOf("c1")).toBeUndefined();
  });
  test("the saved note can be undone", async () => {
    await say("brain dump"); await say("one, two"); await say("save it");
    expect(noteRows().length).toBe(1);
    const undo = db.select().from(toolUndo).all().at(-1)!;
    expect(runUndo(adult() as never, undo.id).ok).toBe(true);
    expect(noteRows().length).toBe(0);
  });
});
