// Background commands a coding agent started (Claude Code reports them): listed while the turn runs, stopped one at a time.
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { createAcpAgent } from "@/lib/codingAcp";
import { __resetBackgroundForTests, listBackground, openBackground, stopBackground } from "@/lib/codingBackground";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { createCodingSession } from "@/lib/codingSessions";
import { TestClient } from "./client";
import { input, startRig } from "./codingRig";
import type { PersonRow } from "@/types";
import type { CodingHost, CodingStreamEvent } from "@/lib/codingBridge";

const STUB = join(import.meta.dir, "fixtures", "acp-stub.mjs");
const streamed: CodingStreamEvent[] = [];
const host: CodingHost = { emit: () => undefined, stream: (e) => streamed.push(e), permit: async () => "deny" };
const agent = (worker: "claude-code" | "codex") => createAcpAgent({ worker, launch: () => ({ cmd: process.execPath, args: [STUB] }), workspaceOf: () => mkdtempSync(join(tmpdir(), "bg-ws-")), personOf: () => "p1", mayUseOutside: () => true, store: { get: () => null, set: () => undefined } });
const run = (a: ReturnType<typeof agent>, sessionId: string, message: string, signal: AbortSignal) => a.runTurn({ sessionId, turnId: "turn-1", tier: "standard", message, signal, host });
const until = async (check: () => boolean) => { for (let i = 0; i < 400 && !check(); i++) await Bun.sleep(10); expect(check()).toBe(true); };

let rig: ReturnType<typeof startRig> | undefined;
afterEach(() => { __resetBackgroundForTests(); streamed.length = 0; rig?.restore(); rig = undefined; });

describe("background commands", () => {
  test("running ones are listed, stopping one stops exactly that one, and the list empties with the turn", async () => {
    const stop = new AbortController();
    const turn = run(agent("claude-code"), "csess-bg0001", "bgtask", stop.signal);
    await until(() => listBackground("csess-bg0001").length === 2);
    expect(listBackground("csess-bg0001")).toEqual([
      { id: "bg-1", name: "bun run dev", description: "Dev server", monitor: false, can_stop: true },
      { id: "bg-2", name: "watch log", description: "Watching the log", monitor: true, can_stop: false },
    ]);
    expect(listBackground("csess-other1")).toEqual([]);
    expect(await stopBackground("csess-other1", "bg-1")).toBe("gone");
    expect(await stopBackground("csess-bg0001", "bg-2")).toBe("refused");
    expect(await stopBackground("csess-bg0001", "bg-9")).toBe("gone");
    expect(await stopBackground("csess-bg0001", "bg-1")).toBe("stopped");
    await turn;
    expect(listBackground("csess-bg0001")).toEqual([]);
  });
  test("only Claude Code is asked to report them", async () => {
    for (const [worker, want] of [["claude-code", "air=true"], ["codex", "air=false"]] as const) {
      streamed.length = 0;
      await run(agent(worker), "csess-bg0002", "airreport", new AbortController().signal);
      expect(streamed.map((e) => String(e.detail.text ?? "")).join("")).toContain(want);
    }
  });
});

describe("the routes", () => {
  test("the owner reads and stops; a missing command and another person get not found", async () => {
    rig = startRig({});
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
    const s = createCodingSession(actor, input({ mode: "ask" }));
    const stopped: string[] = [];
    openBackground(s.id, async (id) => { stopped.push(id); return true; }).note({ sessionUpdate: "async_task_spawned", asyncTaskId: "bg-1", name: "bun run dev", canStop: true });
    const listed = await client.get(`/api/code/sessions/${s.id}/background`);
    expect(((await listed.json()) as { id: string }[]).map((t) => t.id)).toEqual(["bg-1"]);
    const made = await client.post("/api/people", { displayName: "Marlow", role: "adult", secret: "0000" });
    const { id } = (await made.json()) as { id: string };
    const other = new TestClient(); await other.post("/api/auth/verify-secret", { personId: id, secret: "0000" });
    expect((await other.get(`/api/code/sessions/${s.id}/background`)).status).toBeGreaterThanOrEqual(403);
    expect((await other.post(`/api/code/sessions/${s.id}/background/bg-1/stop`, {})).status).toBeGreaterThanOrEqual(403);
    expect(stopped).toEqual([]);
    expect((await client.post(`/api/code/sessions/${s.id}/background/bg-9/stop`, {})).status).toBe(404);
    expect((await client.post(`/api/code/sessions/${s.id}/background/bg-1/stop`, {})).status).toBe(200);
    expect(stopped).toEqual(["bg-1"]);
  });
});
