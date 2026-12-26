// Bench lane, never the gate: rows 14 (a message while it works), 15 (attachments) and 17 (watchdog) against the REAL Claude Code, through Home's own routes.
// Skipped unless MAIPAI_CLAUDE_REAL_DATA names a data folder in which one person signed in with the program in a terminal (see scripts/bench/claude-code-real-run.sh)
// and MAIPAI_ACP_DIR names the folder with the pinned adapter. It spends that person's plan: about eight one-line turns on the smallest model.
// The program runs in that person's own config home. Nothing of a sign-in is read, copied or printed.
//   cd backend && MAIPAI_CLAUDE_REAL_DATA=<data folder> MAIPAI_CLAUDE_REAL_PERSON=<id> MAIPAI_ACP_DIR=<folder> bun test tests/codingClaudeCodeReal.test.ts
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { acpInstalled, acpLaunchFor, createAcpAgent } from "@/lib/codingAcp";
import { pendingRequestsFor } from "@/lib/codingBridge";
import { setOutsideCredentialCheck } from "@/lib/codingOutside";
import { __setPersonHomeRootForTests } from "@/lib/codingPersonHome";
import { __setBudgetMsForTests, registerCodingAgent } from "@/lib/codingTurns";
import { claudeCodeHooks } from "@/lib/codingWorkers/claudeCode";
import type { PersonRow } from "@/types";
import { TestClient } from "./client";
import { startRig, input } from "./codingRig";
import { until } from "./codingClaudeCodeHarness";

const DATA = process.env.MAIPAI_CLAUDE_REAL_DATA ?? ""; const PERSON = process.env.MAIPAI_CLAUDE_REAL_PERSON ?? "person-claudeproof";
const real = DATA !== "" && acpInstalled("claude-code");
const RESULT = process.env.MAIPAI_CLAUDE_REAL_OUT ?? "";
const rows: Record<string, string> = {};
const mark = (row: string, ok: boolean): void => { rows[row] = rows[row] === "fail" ? "fail" : ok ? "pass" : "fail"; if (RESULT) writeFileSync(RESULT, JSON.stringify(rows, null, 1)); };

type View = { session: { state: string }; queued: { id: string; text: string }[]; requests: { request_id: string }[] };
let restore: (() => void) | null = null;
afterEach(() => { restore?.(); restore = null; });

async function realApi(over: { quietMs?: number; quietToolMs?: number } = {}) {
  const base = startRig(); const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
  __setPersonHomeRootForTests(join(DATA, "coding-accounts")); setOutsideCredentialCheck(() => true);
  const workspace = mkdtempSync(join(tmpdir(), "claude-real-routes-")); const memory = new Map<string, string>();
  const agent = createAcpAgent({
    worker: "claude-code", launch: () => acpLaunchFor("claude-code"),
    workspaceOf: () => workspace, personOf: () => PERSON, mayUseOutside: () => true,
    store: { get: (_p: string, s: string) => memory.get(s) ?? null, set: (_p: string, s: string, id: string) => { memory.set(s, id); } },
    choices: () => ({ effort: "low" }), hooks: claudeCodeHooks({ modelOf: () => "haiku", modeOf: () => "ask" }),
    ...(over.quietMs ? { quietMs: over.quietMs } : {}), ...(over.quietToolMs ? { quietToolMs: over.quietToolMs } : {}),
  });
  registerCodingAgent("claude-code", agent);
  restore = () => { __setBudgetMsForTests(null); setOutsideCredentialCheck(null); __setPersonHomeRootForTests(null); base.restore(); };
  const make = async (mode = "ask"): Promise<string> => ((await (await client.post("/api/code/sessions", input({ mode, worker: "claude-code", ...(mode === "auto_edit" ? { confirm: "allow" } : {}) }))).json()) as { id: string }).id;
  const read = async (id: string): Promise<View> => (await (await client.get(`/api/code/sessions/${id}`)).json()) as View;
  const talk = async (id: string): Promise<string> => JSON.stringify(await (await client.get(`/api/code/sessions/${id}/messages`)).json());
  const settled = (id: string, ms = 120_000) => until(async () => { const v = await read(id); return !["queued", "starting", "working", "needs_you"].includes(v.session.state) && v.queued.length === 0; }, ms);
  return { client, actor, workspace, make, read, talk, settled };
}

/** A small solid red picture, made here so no file is kept in the repo. */
function redPng(): string {
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf: Buffer): number => { let c = 0xffffffff; for (const b of buf) c = table[(c ^ b) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer): Buffer => { const head = Buffer.alloc(4); head.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const tail = Buffer.alloc(4); tail.writeUInt32BE(crc(body)); return Buffer.concat([head, body, tail]); };
  const size = 32; const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array.from({ length: size }, () => Buffer.from([255, 0, 0])))]);
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]).toString("base64");
}

describe.skipIf(!real)("Claude Code, the real program through Home's routes", () => {
  test("row 14: a message sent while it works waits its turn, can be taken back, and runs next on the same conversation", async () => {
    const api = await realApi(); const id = await api.make();
    let ok = false;
    try {
      await api.client.post(`/api/code/sessions/${id}/messages`, { text: "Remember the word marmalade. Run the shell command `sleep 15` with the Bash tool, then reply with the single word first." });
      await until(async () => (await api.read(id)).session.state === "working", 60_000);
      const kept = (await (await api.client.post(`/api/code/sessions/${id}/messages`, { text: "Which word did I ask you to remember? Reply with that word only." })).json()) as { queued_message_id?: string; turn_id?: string };
      const dropped = (await (await api.client.post(`/api/code/sessions/${id}/messages`, { text: "Reply with the single word pineapple." })).json()) as { queued_message_id?: string };
      expect(kept.queued_message_id).toBeTruthy(); expect(kept.turn_id).toBeUndefined(); expect(dropped.queued_message_id).toBeTruthy();
      expect((await api.read(id)).queued.length).toBe(2);
      expect((await api.client.delete(`/api/code/sessions/${id}/queue/${dropped.queued_message_id}`)).status).toBe(200);
      expect((await api.read(id)).queued.length).toBe(1);
      await api.settled(id);
      const talk = await api.talk(id);
      expect(talk).toMatch(/first/i); expect(talk.match(/marmalade/gi)!.length).toBeGreaterThanOrEqual(2); // asked, then answered from the same conversation
      expect(talk).not.toMatch(/pineapple/i); // the message taken back never ran
      ok = true;
    } finally { mark("row14", ok); }
  }, 240_000);

  test("row 14: send now ends the run at its next finished step and the queued message runs on the same conversation", async () => {
    const api = await realApi(); const id = await api.make();
    let ok = false;
    try {
      await api.client.post(`/api/code/sessions/${id}/messages`, { text: "Remember the word quince. Run the shell command `sleep 4` with the Bash tool. After it finishes run the shell command `sleep 90` with the Bash tool. Then reply done." });
      await until(async () => (await api.read(id)).session.state === "working", 60_000);
      const started = Date.now();
      const next = (await (await api.client.post(`/api/code/sessions/${id}/messages`, { text: "Which word did I ask you to remember? Reply with that word only." })).json()) as { queued_message_id: string };
      expect((await api.client.post(`/api/code/sessions/${id}/queue/${next.queued_message_id}/now`, {})).status).toBe(200);
      await api.settled(id);
      const took = Date.now() - started;
      expect(await api.talk(id)).toMatch(/quince[^]*quince/i);
      expect(took).toBeLessThan(85_000); // well before the 90 second step could have finished
      ok = true;
    } finally { mark("row14", ok); }
  }, 240_000);

  test("row 15: a file and a picture attached to a message reach the program, and it answers from them", async () => {
    const api = await realApi(); const id = await api.make();
    let ok = false;
    try {
      writeFileSync(join(api.workspace, "note.txt"), "The secret fruit is kumquat.\n");
      const res = await api.client.post(`/api/code/sessions/${id}/messages`, { text: "Do not use any tool. From the attached file, which fruit is the secret one? And what single color fills the attached picture? Reply with those two words only.", attachments: [{ kind: "image", name: "color.png", mime: "image/png", data: redPng() }, { kind: "file", name: "note.txt", path: "note.txt" }] });
      expect(res.status).toBe(202);
      await api.settled(id);
      const talk = await api.talk(id);
      // The file's words are not kept in the transcript (only its name), so both words can only come from the program's answer.
      expect(talk).toMatch(/"role":"agent","parts":\[\{"type":"text","text":"[^"]*kumquat/i);
      expect(talk).toMatch(/"role":"agent","parts":\[\{"type":"text","text":"[^"]*\bred\b/i);
      ok = true;
    } finally { mark("row15", ok); }
  }, 180_000);

  test("row 17: a step that stays silent past the limit for a running step is ended by Home with a plain reason", async () => {
    // Home gives a running step a longer silence limit than the 90 seconds between steps (30 minutes; a build can be quiet that long). Here that limit is 12 seconds.
    const api = await realApi({ quietMs: 12_000, quietToolMs: 12_000 }); const id = await api.make();
    let ok = false;
    try {
      await api.client.post(`/api/code/sessions/${id}/messages`, { text: "Run the shell command `sleep 60` with the Bash tool, then reply done." });
      await until(async () => ["failed", "idle", "paused"].includes((await api.read(id)).session.state), 90_000);
      const talk = await api.talk(id);
      expect((await api.read(id)).session.state).toBe("failed");
      expect(talk).toMatch(/"type":"stopped","reason":"error","code":"[a-z_]+"/);
      expect(talk).not.toMatch(/\bdone\b"/);
      ok = true;
    } finally { mark("row17", ok); }
  }, 180_000);

  test("row 17: an ask nobody answers ends by the session's own time limit and its card closes", async () => {
    const api = await realApi(); __setBudgetMsForTests(25_000); const id = await api.make();
    let ok = false;
    try {
      await api.client.post(`/api/code/sessions/${id}/messages`, { text: "Write a file named wait.txt containing the word no. Reply in five words or fewer." });
      await until(() => pendingRequestsFor(api.actor.id, id).length === 1, 90_000);
      await until(async () => ["idle", "failed", "paused"].includes((await api.read(id)).session.state), 90_000);
      expect(pendingRequestsFor(api.actor.id, id)).toEqual([]);
      ok = true;
    } finally { mark("row17", ok); }
  }, 240_000);
});
