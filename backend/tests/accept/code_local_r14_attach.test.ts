// R14 (local coder): attach a text file and a picture to a message, through the HTTP API.
// Already worked: POST /{id}/upload puts the file in the session's own uploads folder, with a size cap, a credential scan and a plain message over the cap.
// Built here: POST /{id}/messages takes `attachments` (paths from the upload answer). The prompt the agent receives names each file; a picture is sent only
// when the Stack says the coding model reads pictures, otherwise the send is refused before anything starts, with what went wrong and what to do.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { __setWorkspaceRootForTests, codingWorkspace } from "@/lib/codingShare";
import { UPLOAD_MAX_BYTES } from "@/lib/codingUpload";
import { __setCodingImageInputForTests } from "@/lib/codingLocalTurnAttach";
import { TestClient } from "../client";
import { ENV, settled, startRig } from "../codingRig";

let rig: ReturnType<typeof startRig>; let client: TestClient; let actor: { id: string }; let base = "";
beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), "code-r14-")); __setWorkspaceRootForTests(join(base, "coding"));
  rig = startRig(); client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
});
afterEach(() => { rig.restore(); __setCodingImageInputForTests(null); __setWorkspaceRootForTests(null); rmSync(base, { recursive: true, force: true }); });

const body = { title: "Fix it", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: ENV };
const make = async () => (await (await client.post("/api/code/sessions", body)).json()) as { id: string };
const upload = async (id: string, name: string, bytes: Uint8Array | string, type = "application/octet-stream") => {
  const form = new FormData(); form.set("file", new File([bytes], name, { type }));
  return client.postForm(`/api/code/sessions/${id}/upload`, form);
};
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
const sendWith = (id: string, text: string, attachments: string[]) => client.post(`/api/code/sessions/${id}/messages`, { text, attachments });

describe("R14 attach", () => {
  test("a text file lands in this session's workspace only, and the prompt names it", async () => {
    const s = await make(); const other = await make();
    const res = await upload(s.id, "notes.txt", "the thermostat reads 5 degrees low");
    expect(res.status).toBe(201);
    const { path } = (await res.json()) as { path: string };
    expect(path).toBe("uploads/notes.txt");
    expect(readdirSync(join(codingWorkspace(actor.id, s.id), "uploads"))).toEqual(["notes.txt"]);
    expect(existsSync(join(codingWorkspace(actor.id, other.id), "uploads"))).toBe(false);
    expect((await sendWith(s.id, "read the notes", [path])).status).toBe(202); await settled();
    expect(rig.agent.calls).toHaveLength(1);
    expect(rig.agent.calls[0]!.message).toContain("read the notes");
    expect(rig.agent.calls[0]!.message).toContain("- uploads/notes.txt");
  });
  test("a picture is sent when the Stack says the coding model reads pictures", async () => {
    __setCodingImageInputForTests(true);
    const s = await make();
    const { path } = (await (await upload(s.id, "shot.png", PNG, "image/png")).json()) as { path: string };
    expect((await sendWith(s.id, "what is wrong here", [path])).status).toBe(202); await settled();
    expect(rig.agent.calls[0]!.message).toContain("- uploads/shot.png");
  });
  test("a picture is refused up front when the Stack says the model does not read pictures, and nothing starts or waits", async () => {
    __setCodingImageInputForTests(false);
    const s = await make();
    const { path } = (await (await upload(s.id, "shot.png", PNG, "image/png")).json()) as { path: string };
    const res = await sendWith(s.id, "what is wrong here", [path]);
    expect(res.status).toBe(400);
    const msg = ((await res.json()) as { error: string }).error;
    expect(msg).toContain("cannot look at pictures");
    expect(msg).toContain("Describe the picture");
    expect(msg).toContain("attach a text file");
    await settled();
    expect(rig.agent.calls).toHaveLength(0);
    const view = (await (await client.get(`/api/code/sessions/${s.id}`)).json()) as { queued: unknown[] };
    expect(view.queued).toEqual([]);
  });
  test("a picture together with a text file is refused as a whole, not sent without the picture", async () => {
    __setCodingImageInputForTests(false);
    const s = await make();
    const a = (await (await upload(s.id, "a.txt", "hello")).json()) as { path: string };
    const b = (await (await upload(s.id, "b.png", PNG, "image/png")).json()) as { path: string };
    expect((await sendWith(s.id, "look", [a.path, b.path])).status).toBe(400);
    await settled(); expect(rig.agent.calls).toHaveLength(0);
  });
  test("a file over the size cap gets a plain message and nothing is stored", async () => {
    const s = await make();
    const res = await upload(s.id, "big.txt", new Uint8Array(UPLOAD_MAX_BYTES + 1).fill(120));
    expect(res.status).toBe(400);
    const msg = ((await res.json()) as { error: string }).error;
    expect(msg).toContain("larger than"); expect(msg).toContain("Choose a smaller file");
    expect(existsSync(join(codingWorkspace(actor.id, s.id), "uploads", "big.txt"))).toBe(false);
  });
  test("a path outside the session's uploads, a link, a missing file and another session's file are all refused", async () => {
    const s = await make(); const other = await make();
    await upload(other.id, "theirs.txt", "not yours");
    await upload(s.id, "mine.txt", "mine");
    symlinkSync("/etc/hosts", join(codingWorkspace(actor.id, s.id), "uploads", "link.txt"));
    for (const bad of ["../x.txt", "/etc/hosts", "uploads/../../x", "uploads/missing.txt", "uploads/link.txt", "other/mine.txt"]) {
      const res = await sendWith(s.id, "read", [bad]);
      expect(res.status).toBe(400);
    }
    expect((await sendWith(s.id, "read", [`uploads/theirs.txt`])).status).toBe(400);
    await settled(); expect(rig.agent.calls).toHaveLength(0);
  });
  test("a message with attachments that waits in the queue keeps the reference when it runs", async () => {
    const s = await make();
    await (await client.post(`/api/code/sessions/${s.id}/messages`, { text: "first" })).json(); await settled();
    await upload(s.id, "later.txt", "x");
    const queued = await sendWith(s.id, "second", ["uploads/later.txt"]);
    expect(((await queued.json()) as { queued_message_id?: string }).queued_message_id).toBeTruthy();
    rig.agent.finishAll(); await settled();
    expect(rig.agent.calls.map((c) => c.message)[1]).toContain("- uploads/later.txt");
  });
});
