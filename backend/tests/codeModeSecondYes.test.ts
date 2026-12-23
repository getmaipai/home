// CODE-11: the riskiest mode ("edits by itself") takes a second yes that the backend enforces, records it in the audit trail, and an
// unattended start never begins without a recorded Allow. Every mode has a plain-words description.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people, toolAudit } from "@/db/schema";
import { TestClient } from "./client";
import { ENV, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>; let client: TestClient; let actor: { id: string };
beforeEach(async () => {
  rig = startRig(); client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
});
afterEach(() => rig.restore());
const body = (over: object = {}) => ({ title: "Fix it", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: ENV, ...over });
const make = async (over: object = {}) => (await (await client.post("/api/code/sessions", body(over))).json()) as { id: string; mode: string };
const allows = () => db.select().from(toolAudit).where(eq(toolAudit.personId, actor.id)).all().filter((r) => r.tool === "code" && r.action === "mode:auto_edit");

describe("second yes for edits by itself", () => {
  test("a mode change to auto_edit without the yes is refused by the backend and nothing changes", async () => {
    const s = await make();
    const res = await client.put(`/api/code/sessions/${s.id}/mode`, { mode: "auto_edit" });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toContain("Allow");
    const got = (await (await client.get(`/api/code/sessions/${s.id}`)).json()) as { session: { mode: string } };
    expect(got.session.mode).toBe("ask");
    expect(allows().length).toBe(0);
  });
  test("with the yes it is accepted and audited", async () => {
    const s = await make();
    const res = await client.put(`/api/code/sessions/${s.id}/mode`, { mode: "auto_edit", confirm: "allow" });
    expect(res.status).toBe(200); expect(((await res.json()) as { mode: string }).mode).toBe("auto_edit");
    expect(allows().map((r) => r.decision)).toEqual(["answered_yes"]);
  });
  test("plan and ask need no yes", async () => {
    const s = await make();
    expect((await client.put(`/api/code/sessions/${s.id}/mode`, { mode: "plan" })).status).toBe(200);
    expect((await client.put(`/api/code/sessions/${s.id}/mode`, { mode: "ask" })).status).toBe(200);
  });
  test("an unattended or auto_edit start is refused without a recorded Allow, and accepted once the owner allowed", async () => {
    for (const mode of ["unattended", "auto_edit"]) {
      const res = await client.post("/api/code/sessions", body({ mode }));
      expect(res.status).toBe(403); expect(((await res.json()) as { error: string }).error).toContain("Allow");
    }
    const s = await make();
    await client.put(`/api/code/sessions/${s.id}/mode`, { mode: "auto_edit", confirm: "allow" });
    expect((await client.post("/api/code/sessions", body({ mode: "unattended" }))).status).toBe(201);
  });
  test("a start that carries the yes is recorded", async () => {
    expect((await client.post("/api/code/sessions", body({ mode: "auto_edit", confirm: "allow" }))).status).toBe(201);
    expect(allows().length).toBe(1);
  });
});

describe("mode descriptions", () => {
  test("every mode has a plain line and only edits by itself needs the second yes", async () => {
    const res = await client.get("/api/code/sessions/modes");
    const { modes } = (await res.json()) as { modes: Array<{ id: string; description: string; needs_second_yes: boolean; warning?: string }> };
    expect(modes.map((m) => m.id)).toEqual(["plan", "ask", "auto_edit", "unattended", "measure_first"]);
    for (const m of modes) expect(m.description.length).toBeGreaterThan(10);
    expect(modes.filter((m) => m.needs_second_yes).map((m) => m.id)).toEqual(["auto_edit", "unattended"]);
    expect(modes.find((m) => m.id === "auto_edit")!.warning).toContain("without asking");
  });
});
