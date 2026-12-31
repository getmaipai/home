// Claude Code row 21: nothing of the sign-in reaches Home's records. The real adapter sends sign-in notices that carry the account's
// email; this recording adds made-up ones with marker values. None of it may reach the event stream, the transcript, the database or the log.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { sqlite } from "@/db";
import { pendingRequestsFor } from "@/lib/codingBridge";
import { __setLoginSpawnerForTests } from "@/lib/codingOutsideLogin";
import { claudeApi, claudeRig, fixturePath, runTurn, seenHost, until } from "./codingClaudeCodeHarness";
import { input } from "./codingRig";

let restore: (() => void) | null = null;
afterEach(() => { __setLoginSpawnerForTests(null); restore?.(); restore = null; });
const MARKERS = ["sage@example.com", "LEAK-MARKER-TOKEN", "LEAK-MARKER-CODE", "LEAK-MARKER-ORG"];
/** Every text value in every table of the test database, as one string. */
function wholeDatabase(): string {
  const tables = sqlite.query("select name from sqlite_master where type = 'table'").all() as { name: string }[];
  return tables.map((t) => JSON.stringify(sqlite.query(`select * from "${t.name}"`).all())).join("\n");
}

describe("Claude Code row 21: no leak of the sign-in", () => {
  test("the recording really carries the markers", () => {
    const raw = readFileSync(fixturePath("authnote"), "utf8");
    for (const m of MARKERS) expect(raw).toContain(m);
  });
  test("sign-in notices from the adapter reach neither the stream nor the events", async () => {
    const h = seenHost();
    await runTurn(claudeRig("authnote"), h.host);
    const out = JSON.stringify([h.streamed, h.emitted, h.asked]);
    for (const m of MARKERS) expect(out).not.toContain(m);
  });
  test("after a whole turn through Home's routes, the transcript, the event list, the database and the log hold none of it", async () => {
    const logged: string[] = []; const real = { log: console.log, warn: console.warn, error: console.error, info: console.info };
    for (const k of Object.keys(real) as (keyof typeof real)[]) console[k] = (...a: unknown[]) => { logged.push(a.map(String).join(" ")); };
    try {
      const api = await claudeApi("authnote"); restore = api.restore;
      const { id } = (await (await api.client.post("/api/code/sessions", input({ mode: "ask", worker: "claude-code" }))).json()) as { id: string };
      await api.client.post(`/api/code/sessions/${id}/messages`, { text: "go" });
      await until(async () => { const open = pendingRequestsFor(api.actor.id, id)[0]; if (open) await api.client.post(`/api/code/sessions/${id}/requests/${open.request_id}`, { answer: "allow", scope: "once" }); return ((await (await api.client.get(`/api/code/sessions/${id}`)).json()) as { session: { state: string } }).session.state === "idle" && api.rig.sent().some((m) => m.method === "session/prompt"); });
      const seen = [await (await api.client.get(`/api/code/sessions/${id}`)).text(), await (await api.client.get(`/api/code/sessions/${id}/messages`)).text(), await (await api.client.get(`/api/code/sessions/${id}/events`)).text(), wholeDatabase(), logged.join("\n")].join("\n");
      for (const m of MARKERS) expect(seen).not.toContain(m);
    } finally { Object.assign(console, real); }
  }, 30_000);
  test("connect for Claude Code shows the program's link to that person and keeps it nowhere: not in the database, not in the log", async () => {
    const logged: string[] = []; const real = { log: console.log, warn: console.warn, error: console.error, info: console.info };
    for (const k of Object.keys(real) as (keyof typeof real)[]) console[k] = (...a: unknown[]) => { logged.push(a.map(String).join(" ")); };
    try {
      const api = await claudeApi("start"); restore = api.restore; let spawned = 0;
      __setLoginSpawnerForTests(() => { spawned += 1; return { stdout: new Response("If the browser didn't open, visit: https://claude.ai/oauth/authorize?state=LEAK-MARKER-STATE\n\nPaste code here if prompted > ").body, stderr: null, stdin: { write: () => undefined, end: () => undefined }, kill: () => undefined, exited: new Promise<number>(() => undefined) }; });
      const answer = await (await api.client.post("/api/code/accounts/claude_code/connect", {})).text();
      expect(spawned).toBe(1);
      expect(answer).toContain("LEAK-MARKER-STATE"); // the person needs the link to sign in
      for (const where of [wholeDatabase(), logged.join("\n")]) expect(where).not.toContain("LEAK-MARKER-STATE");
    } finally { Object.assign(console, real); }
  });
});
