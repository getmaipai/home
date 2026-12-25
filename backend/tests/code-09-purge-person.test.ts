// CODE-09 purge: erasing a person removes their workspace folders and ends their sandboxes; a failed sandbox end at purge is logged; restore and purge work through the chat list routes.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { OpenAPIHono } from "@hono/zod-openapi";
import { db } from "@/db";
import { sessions } from "@/db/schema";
import { createCodingSession } from "@/lib/codingSessions";
import { deleteCodingSession, destroySandboxForPurge, setCodingRuntime } from "@/lib/codingTurns";
import { __setWorkspaceRootForTests, codingWorkspace } from "@/lib/codingShare";
import { ensureWorkspaceConversation } from "@/lib/codeWorkspaceConversations";
import { deletePerson } from "@/lib/personLifecycle";
import { logsDir } from "@/lib/paths";
import { conversationsRoutes } from "@/routes/conversations";
import { trashRoutes } from "@/routes/trash";
import type { PersonRow } from "@/types";
import { fakeAgent } from "./codingFakes";
import { input, owner, person, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>; let root = "";
const app = new OpenAPIHono(); app.route("/api/conversations", conversationsRoutes); app.route("/api/trash", trashRoutes);
beforeEach(() => { rig = startRig(); root = fs.mkdtempSync(path.join(os.tmpdir(), "code09-purge-")); __setWorkspaceRootForTests(root); });
afterEach(() => { __setWorkspaceRootForTests(null); rig.restore(); fs.rmSync(root, { recursive: true, force: true }); });

function withFiles(actor: PersonRow) {
  const session = createCodingSession(actor, input());
  const work = codingWorkspace(actor.id, session.id);
  fs.mkdirSync(work, { recursive: true }); fs.writeFileSync(path.join(work, "a.txt"), "x");
  return { session, work };
}
function cookieOf(actor: PersonRow): string {
  const token = `token-${actor.id}`; const at = new Date().toISOString();
  db.insert(sessions).values({ id: `auth-${actor.id}`, personId: actor.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: at, lastSeenAt: at } as never).run();
  return `session=${token}`;
}
const logText = () => { try { return fs.readFileSync(path.join(logsDir, "hub.log"), "utf8"); } catch { return ""; } };

test("code09 erase: deleting a person removes every workspace folder of theirs and ends each sandbox, and leaves other people's folders", async () => {
  const admin = owner(); const target = person("adult"); const other = person("adult");
  const a = withFiles(target); const b = withFiles(target); const keep = withFiles(other);
  expect(deletePerson(admin, target.id).ok).toBe(true);
  expect(fs.existsSync(a.work)).toBe(false); expect(fs.existsSync(b.work)).toBe(false);
  expect(fs.existsSync(path.join(root, target.id))).toBe(false);
  expect(fs.existsSync(keep.work)).toBe(true);
  await new Promise((r) => setTimeout(r, 10));
  expect(rig.sandbox.events).toEqual(expect.arrayContaining([`destroy:${a.session.id}`, `destroy:${b.session.id}`]));
  expect(rig.sandbox.events).not.toContain(`destroy:${keep.session.id}`);
});

test("code09 purge: a sandbox that will not end at purge is logged and reported, not swallowed", async () => {
  setCodingRuntime({ agent: fakeAgent().agent, sandbox: { start: async () => undefined, stop: async () => undefined, destroy: async () => { throw new Error("stack down"); }, restoreCheckpoint: async () => undefined } as never });
  expect(await destroySandboxForPurge("csess-purgefail01")).toBe(false);
  expect(logText()).toContain("sandbox_purge_destroy_failed session=csess-purgefail01");
});

test("code09 purge: through the chat list, delete hides the chat, restore brings it back with its files, purge removes it and the folder", async () => {
  const actor = person("adult"); const cookie = cookieOf(actor); const headers = { cookie };
  const { session, work } = withFiles(actor); ensureWorkspaceConversation(actor, session.id);
  const list = async () => {
    const res = await app.request("http://localhost/api/conversations?kind=workspace&view=code", { headers });
    if (!res.ok) throw new Error(`list ${res.status}`);
    return ((await res.json()) as { coding_session_id: string }[]).map((r) => r.coding_session_id);
  };
  expect(await list()).toContain(session.id);
  await deleteCodingSession(actor, session.id);
  expect(await list()).not.toContain(session.id);
  const restored = await app.request(`http://localhost/api/trash/coding_session/${session.id}/restore`, { method: "POST", headers });
  expect(restored.status).toBe(200);
  expect(await list()).toContain(session.id);
  expect(fs.readFileSync(path.join(work, "a.txt"), "utf8")).toBe("x");
  await deleteCodingSession(actor, session.id);
  const purged = await app.request(`http://localhost/api/trash/coding_session/${session.id}`, { method: "DELETE", headers });
  expect(purged.status).toBe(200);
  expect(await list()).not.toContain(session.id);
  expect(fs.existsSync(path.dirname(work))).toBe(false);
  expect((await app.request(`http://localhost/api/trash/coding_session/${session.id}`, { method: "DELETE", headers })).status).toBe(404);
});
