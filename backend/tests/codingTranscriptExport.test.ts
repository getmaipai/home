// P3-FO-16-EXPORT: GET /api/code/sessions/{id}/export returns the person's own session as redacted Markdown, owner only, as an attachment, never cached.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { grants, people } from "@/db/schema";
import { invalidatePass } from "@/lib/filter/passCache";
import { nextHlc } from "@/lib/hlc";
import { appendCodingMessage } from "@/lib/codingTranscript";
import { codingWorkspace } from "@/lib/codingShare";
import { setHouseholdSettingValue } from "@/lib/settings";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { TestClient } from "./client";
import { exportCodingSession } from "@/lib/codingTranscriptExport";
import { ENV, person, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>; let client: TestClient; let actor: { id: string };
beforeEach(async () => {
  rig = startRig(); client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
});
afterEach(() => rig.restore());
const make = async (title = "Fix the thermostat: v2 / ../x") => (await (await client.post("/api/code/sessions", { title, repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: ENV })).json()) as { id: string };
const say = (sid: string, role: "user" | "agent" | "system", parts: Parameters<typeof appendCodingMessage>[0]["parts"]) => appendCodingMessage({ sessionId: sid, personId: actor.id, role, parts });

describe("GET /api/code/sessions/{id}/export", () => {
  test("renders title, date, who spoke, tool lines as code blocks, approvals and questions as lines", async () => {
    const s = await make();
    say(s.id, "user", [{ type: "text", text: "Fix the thermostat bug" }]);
    say(s.id, "agent", [
      { type: "text", text: "Looking now." },
      { type: "tool", tool: "command", status: "done", summary: "bun test thermostat.test.ts", exit_code: 0 },
      { type: "approval", request_id: "r1", effect: "push", status: "allowed" },
      { type: "question", request_id: "q1", question: "Which room?", options: ["Kitchen", "Den"], answered: "Den" },
    ]);
    say(s.id, "system", [{ type: "usage", input: 1, output: 1 }]);
    const res = await client.get(`/api/code/sessions/${s.id}/export`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/markdown");
    expect(res.headers.get("cache-control")).toContain("no-store");
    const disposition = res.headers.get("content-disposition")!;
    expect(disposition).toMatch(/^attachment; filename="[a-z0-9-]+-\d{4}-\d{2}-\d{2}\.md"$/);
    expect(disposition).not.toContain("..");
    const md = await res.text();
    expect(md).toStartWith("# Fix the thermostat: v2 / ../x\n");
    expect(md).toMatch(/\n\*\*Sage:\*\* Fix the thermostat bug/);
    expect(md).toContain("**Agent:** Looking now.");
    expect(md).toMatch(/```\nRan: bun test thermostat\.test\.ts \(exit 0\)\n```/);
    expect(md).toContain("Approval to push: allowed");
    expect(md).toContain("Question: Which room? Answer: Den");
    expect(md).not.toContain("usage");
  });

  test("passes through credential redaction, and leaks no workspace path, host or other person's data", async () => {
    const s = await make();
    const workspace = codingWorkspace(actor.id, s.id);
    say(s.id, "user", [{ type: "text", text: "use token ghp_abcdefghijklmnopqrstuvwxyz0123456789 please" }]);
    say(s.id, "agent", [{ type: "tool", tool: "file_write", status: "done", summary: `edited ${workspace}/src/a.ts`, output: `cwd ${workspace}` }, { type: "text", text: "key maipai_abcdefghijklmnop_0123456789abcdef used" }]);
    const md = await (await client.get(`/api/code/sessions/${s.id}/export`)).text();
    expect(md).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
    expect(md).not.toContain("maipai_abcdefghijklmnop_");
    expect(md).toContain("[credential removed]");
    expect(md).not.toContain(workspace);
    expect(md).not.toContain(actor.id);
    expect(md).toContain("src/a.ts");
  });

  test("owner only: another person's session, an unknown id and a signed-out call are refused alike", async () => {
    const s = await make(); say(s.id, "user", [{ type: "text", text: "private words" }]);
    expect((await new TestClient().get(`/api/code/sessions/${s.id}/export`)).status).toBe(401);
    expect((await client.get("/api/code/sessions/csess-abcdef123456/export")).status).toBe(404);
    const stranger = person("adult");
    const refused = exportCodingSession(stranger, s.id);
    expect(refused).toMatchObject({ ok: false, status: 404 });
    expect(JSON.stringify(refused)).not.toContain("private words");
    expect(exportCodingSession(stranger, "csess-abcdef123456")).toEqual(refused);
  });

  test("coding switched off: the same 404 body as an unknown id", async () => {
    const s = await make(); const unknownBody = await (await client.get("/api/code/sessions/csess-abcdef123456/export")).text();
    setHouseholdSettingValue("coding.enabled", false);
    const res = await client.get(`/api/code/sessions/${s.id}/export`);
    expect(res.status).toBe(404);
    expect(await res.text()).toBe(unknownBody);
  });
  test("a teen, a child and an owner demoted to teen (grant kept) get the same 404 as an unknown id", async () => {
    const s = await make(); say(s.id, "user", [{ type: "text", text: "old private words" }]);
    const unknown = await client.get("/api/code/sessions/csess-abcdef123456/export");
    const unknownBody = await unknown.text();
    for (const role of ["teen", "child"] as const) {
      db.update(people).set({ role }).where(eq(people.id, actor.id)).run(); invalidateSessionCacheForPerson(actor.id);
      const res = await client.get(`/api/code/sessions/${s.id}/export`);
      expect(res.status).toBe(404);
      expect(await res.text()).toBe(unknownBody);
    }
  });

  test("home directory paths of the account never leave in an export", async () => {
    const s = await make();
    say(s.id, "agent", [{ type: "tool", tool: "read", status: "done", summary: "read /Users/jessetorres/Developer/app/a.ts and /home/maipai-admin/x/b.ts" }]);
    const md = await (await client.get(`/api/code/sessions/${s.id}/export`)).text();
    expect(md).not.toContain("jessetorres");
    expect(md).not.toContain("maipai-admin");
    expect(md).toContain("Developer/app/a.ts");
  });

  test("a session over 5 MB is refused with a plain 413 before any rendering", async () => {
    const s = await make();
    for (let i = 0; i < 30; i++) say(s.id, "agent", [{ type: "text", text: `${"x".repeat(199_000)}${i}` }]);
    const res = await client.get(`/api/code/sessions/${s.id}/export`);
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: string }).error).toContain("too large to export");
  });
});

const grantForStranger = (id: string) => { const at = new Date().toISOString(); db.insert(grants).values({ id: `grant-${crypto.randomBytes(6).toString("hex")}`, person: id, action: "use:code", effect: "allow", grantedByPersonId: id, createdAt: at, updatedAt: at, hlc: nextHlc() }).run(); invalidatePass(id); };

describe("a teen with an admin's Code grant: own local-coder sessions only", () => {
  const grantCode = () => {
    const at = new Date().toISOString();
    db.insert(grants).values({ id: `grant-${crypto.randomBytes(6).toString("hex")}`, person: actor.id, action: "use:code", effect: "allow", grantedByPersonId: actor.id, createdAt: at, updatedAt: at, hlc: nextHlc() }).run();
    invalidatePass(actor.id);
  };
  const become = (role: "teen" | "child" | "guest") => { db.update(people).set({ role }).where(eq(people.id, actor.id)).run(); invalidateSessionCacheForPerson(actor.id); };
  // Main records no worker kind yet; the Phase 2 column is `worker` (null means the local coder).
  const addWorkerColumn = () => { try { sqlite.exec("ALTER TABLE coding_sessions ADD COLUMN worker text"); } catch { /* already there */ } };
  const dropWorkerColumn = () => { try { sqlite.exec("ALTER TABLE coding_sessions DROP COLUMN worker"); } catch { /* not there */ } };
  const setWorker = (id: string, worker: string | null) => sqlite.run("UPDATE coding_sessions SET worker = ? WHERE id = ?", [worker, id]);
  const unknown = async () => (await client.get("/api/code/sessions/csess-abcdef123456/export")).text();

  test("a session whose worker kind is not recorded counts as an outside agent: refused", async () => {
    dropWorkerColumn(); // as main stands today: no worker kind recorded
    const s = await make(); say(s.id, "user", [{ type: "text", text: "words" }]); grantCode(); become("teen");
    const body = await unknown();
    const res = await client.get(`/api/code/sessions/${s.id}/export`);
    expect(res.status).toBe(404); expect(await res.text()).toBe(body);
  });
  test("allowed on their own local session; refused on an outside-agent session", async () => {
    addWorkerColumn();
    const local = await make("Local one"); const codex = await make("Codex one");
    say(local.id, "user", [{ type: "text", text: "local words" }]); say(codex.id, "user", [{ type: "text", text: "codex words" }]);
    setWorker(codex.id, "codex"); grantCode(); become("teen");
    const ok = await client.get(`/api/code/sessions/${local.id}/export`);
    expect(ok.status).toBe(200); expect(await ok.text()).toContain("local words");
    const body = await unknown();
    const refused = await client.get(`/api/code/sessions/${codex.id}/export`);
    expect(refused.status).toBe(404); expect(await refused.text()).toBe(body);
  });
  test("another person's session, an ungranted teen, a child with a grant and a guest are refused with the unknown-id body", async () => {
    addWorkerColumn();
    const s = await make(); say(s.id, "user", [{ type: "text", text: "words" }]);
    const body = await unknown();
    const stranger = person("teen"); grantForStranger(stranger.id);
    expect(exportCodingSession(stranger, s.id)).toMatchObject({ ok: false, status: 404 });
    become("teen"); expect((await client.get(`/api/code/sessions/${s.id}/export`)).status).toBe(404); // no grant
    grantCode();
    for (const role of ["child", "guest"] as const) {
      become(role);
      const res = await client.get(`/api/code/sessions/${s.id}/export`);
      expect(res.status).toBe(404); expect(await res.text()).toBe(body);
    }
  });
});
