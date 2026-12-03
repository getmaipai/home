import { describe, expect, test } from "bun:test";
import { db } from "@/db";
import { people } from "@/db/schema";
import { __resetImageEditForTests, __setImageToolsClockForTests, __setImageToolsReaderForTests } from "@/lib/imageEdit";
import { listMediaOps } from "@/lib/mediaOps/registry";
import { StackError } from "@/lib/stack/errors";
import type { StackImageToolsStatus } from "@/lib/stack/client";
import "@/lib/mediaOps/picture";
import { resetDb } from "./reset-db";

const idle: StackImageToolsStatus = { state: "idle", phase: null, vision: true, models: { isnet: true, lama: true, esrgan: true }, limits: {}, operations: [], reason: null };
function person(id: string, role: string) { const now = new Date().toISOString(); db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run(); return db.select().from(people).all().find(p => p.id === id)!; }
let now = 0;
function setup() { resetDb(); __resetImageEditForTests(); now = 0; __setImageToolsClockForTests(() => now); __setImageToolsReaderForTests(async () => idle); const adult = person("fanout-adult", "owner"); return adult; }
async function listing(adult: ReturnType<typeof person>) { return listMediaOps(adult, { input: "picture", includeHelpers: true }); }

describe("media operation listing fanout", () => {
 test("one listing reads the Stack tools once", async () => { const adult = setup(); let calls = 0; __setImageToolsReaderForTests(async () => { calls++; return idle; }); const ops = await listing(adult); expect(calls).toBe(1); expect(ops.length).toBeGreaterThan(5); });
 test("a second listing inside 10 s reuses the answer", async () => { const adult = setup(); let calls = 0; __setImageToolsReaderForTests(async () => { calls++; return idle; }); await listing(adult); await listing(adult); expect(calls).toBe(1); });
 test("after 10 s a stale answer is returned at once and refreshed once", async () => { const adult = setup(); let calls = 0; let release!: (value: typeof idle) => void; __setImageToolsReaderForTests(() => { calls++; return calls === 1 ? Promise.resolve(idle) : new Promise(resolve => { release = resolve; }); }); await listing(adult); now += 11_000; const [a, b] = await Promise.all([listing(adult), listing(adult)]); expect(a.length).toBeGreaterThan(5); expect(b.length).toBeGreaterThan(5); expect(calls).toBe(2); const ready = { ...idle, state: "running" as const }; release(ready); await Promise.resolve(); await listing(adult); expect(calls).toBe(2); });
 test("a failed refresh keeps the stale answer; a first-time failure is not cached", async () => { const adult = setup(); let calls = 0; __setImageToolsReaderForTests(async () => { calls++; if (calls > 1) throw new Error("offline"); return idle; }); await listing(adult); now += 11_000; const old = await listing(adult); expect(old.some(op => op.ready)).toBe(true); await Promise.resolve(); await Promise.resolve(); expect(calls).toBe(2); __resetImageEditForTests(); now = 0; let firstCalls = 0; __setImageToolsClockForTests(() => now); __setImageToolsReaderForTests(async () => { firstCalls++; throw new Error("offline"); }); const failed = await listing(adult); expect(failed.some(op => op.reason?.includes("aren't ready right now"))).toBe(true); await listing(adult); expect(firstCalls).toBe(2); });
 test("a 404 maps to not_installed and is cached", async () => { const adult = setup(); let calls = 0; __setImageToolsReaderForTests(async () => { calls++; throw new StackError("unexpected", "missing", { status: 404 }); }); const ops = await listing(adult); await listing(adult); expect(calls).toBe(1); expect(ops.some(op => op.reason?.includes("aren't installed yet"))).toBe(true); });
});
