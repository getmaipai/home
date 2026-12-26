// P2-G11: the rules around what a person attaches to a Code message: caps, picture types, the session's own folder, the label of where it goes, and the local coder.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claudeApi, until, wait } from "./codingClaudeCodeHarness";
import { input, startRig } from "./codingRig";
import { __resetCodingTurnsForTests, setCodingRuntime } from "@/lib/codingTurns";
import { TestClient } from "./client";
import { codingWorkspace } from "@/lib/codingShare";
import { attachmentBlocks, attachmentNoticeFor, fileOutsideFolder, MAX_ATTACHMENTS, takesBlocks } from "@/lib/codingAttachments";
import { forgetAttachments, loadAttachments, saveAttachments } from "@/lib/codingAttachmentStore";
import { pauseSession, resumeSession, deleteCodingSession } from "@/lib/codingTurns";
import { createCodingSession } from "@/lib/codingSessions";
import { deletePerson } from "@/lib/personLifecycle";
import { trashProvider } from "@/lib/trash/registry";
import "@/lib/trash/codingSessions";
import { db } from "@/db";
import { people } from "@/db/schema";
import { eq } from "drizzle-orm";
import { owner, person } from "./codingRig";

let restore: (() => void) | null = null;
afterEach(() => { restore?.(); restore = null; });
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const img = (over: object = {}) => ({ kind: "image", name: "shot.png", mime: "image/png", data: PNG, ...over });
/** A turn still running when a test ends would write into the next test's database: stop it and wait until the session settles. */
const idle = async (client: TestClient, id: string) => { await client.post(`/api/code/sessions/${id}/stop`, {}); await until(async () => ["idle", "failed", "done", "paused"].includes(((await (await client.get(`/api/code/sessions/${id}`)).json()) as { session: { state: string } }).session.state)); await wait(400); };
async function claudeSession() {
  const api = await claudeApi("start"); restore = api.restore;
  const { id } = (await (await api.client.post("/api/code/sessions", input({ mode: "ask", worker: "claude-code" }))).json()) as { id: string };
  return { api, id };
}

describe("attachments on a Code message", () => {
  test("more than five attachments, a wrong picture type, a fake picture and an oversized picture are refused with a plain 400", async () => {
    const { api, id } = await claudeSession();
    const post = (attachments: unknown[]) => api.client.post(`/api/code/sessions/${id}/messages`, { text: "x", attachments });
    expect((await post(Array.from({ length: MAX_ATTACHMENTS + 1 }, () => img()))).status).toBe(400);
    const svg = await post([img({ mime: "image/svg+xml" })]);
    expect(svg.status).toBe(400); expect(JSON.stringify(await svg.json())).toMatch(/PNG, JPEG, GIF and WebP/);
    const fake = await post([img({ data: Buffer.from("not a picture at all").toString("base64") })]);
    expect(fake.status).toBe(400); expect(JSON.stringify(await fake.json())).toMatch(/not a real PNG/);
    expect((await post([img({ data: Buffer.alloc(11 * 1024 * 1024, 1).toString("base64") })])).status).toBe(400);
    expect(api.rig.sent().some((m) => m.method === "session/prompt")).toBe(false);
  }, 60_000);

  test("the answer says who receives the attachments, and the transcript keeps a note without the picture bytes", async () => {
    const { api, id } = await claudeSession();
    const res = await api.client.post(`/api/code/sessions/${id}/messages`, { text: "see this", attachments: [img()] });
    expect(res.status).toBe(202);
    expect((await res.json() as { attachment_notice: string }).attachment_notice).toContain("Anthropic");
    await until(() => api.rig.sent().some((m) => m.method === "session/prompt")); await idle(api.client, id);
    const transcript = JSON.stringify(await (await api.client.get(`/api/code/sessions/${id}/messages`)).json());
    expect(transcript).toContain('"type":"attachment"'); expect(transcript).toContain("shot.png"); expect(transcript).toContain("Anthropic"); expect(transcript).not.toContain(PNG);
  });

  test("an absolute path, a ~ path and a link out of the folder are refused as outside the session's folder; a plain message has no notice", async () => {
    const { api, id } = await claudeSession();
    const folder = codingWorkspace(api.actor.id, id); mkdirSync(folder, { recursive: true });
    symlinkSync("/etc/hosts", join(folder, "hosts-link"));
    for (const path of ["/etc/passwd", "~/.ssh/id_rsa", "hosts-link"]) {
      const res = await api.client.post(`/api/code/sessions/${id}/messages`, { text: "x", attachments: [{ kind: "file", name: "f", path }] });
      expect(res.status).toBe(400); expect(JSON.stringify(await res.json())).toMatch(/outside this session's folder/i);
    }
    const plain = await api.client.post(`/api/code/sessions/${id}/messages`, { text: "no files" });
    expect(plain.status).toBe(202); expect("attachment_notice" in (await plain.json() as object)).toBe(false);
    await idle(api.client, id);
  });

  test("a large file travels as a link the agent opens itself, not inside the prompt", async () => {
    const { api, id } = await claudeSession();
    writeFileSync(join(api.rig.workspace, "big.txt"), "x".repeat(300 * 1024));
    expect((await api.client.post(`/api/code/sessions/${id}/messages`, { text: "big one", attachments: [{ kind: "file", name: "big.txt", path: "big.txt" }] })).status).toBe(202);
    const mine = (m: { method?: string; params?: any }) => m.method === "session/prompt" && String(m.params.prompt[0].text).includes("big one");
    await until(() => api.rig.sent().some(mine));
    const prompt = api.rig.sent().find(mine)!.params.prompt as { type: string }[];
    expect(JSON.stringify(prompt).slice(0, 400)).toContain("resource_link"); expect(prompt.map((b) => b.type)).toEqual(["text", "resource_link"]);
    await idle(api.client, id);
  });

  test("fileOutsideFolder: inside paths pass, a missing one passes (the turn names it), .. and absolute paths do not", () => {
    expect(fileOutsideFolder("/tmp", "a/b.txt")).toBe(false);
    expect(fileOutsideFolder("/tmp", "../x")).toBe(true);
    expect(fileOutsideFolder("/tmp", "a/../../x")).toBe(true);
    expect(fileOutsideFolder("/tmp", "/tmp/a")).toBe(true);
  });
});

describe("the local coder", () => {
  test("a picture is refused with a plain line; a file in the folder is named in the message the coder reads, also when it waited in the queue", async () => {
    const rig = startRig(); restore = rig.restore;
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const { id } = (await (await client.post("/api/code/sessions", input({ mode: "ask" }))).json()) as { id: string };
    const refused = await client.post(`/api/code/sessions/${id}/messages`, { text: "x", attachments: [img()] });
    expect(refused.status).toBe(400); expect(JSON.stringify(await refused.json())).toMatch(/local coder cannot look at pictures/);
    const first = await client.post(`/api/code/sessions/${id}/messages`, { text: "first" });
    expect(first.status).toBe(202);
    const queued = await client.post(`/api/code/sessions/${id}/messages`, { text: "second", attachments: [{ kind: "file", name: "a.md", path: "docs/a.md" }] });
    const queuedBody = await queued.json() as { queued_message_id?: string; attachment_notice?: string | null };
    expect(queuedBody.queued_message_id).toBeTruthy();
    expect(queuedBody.attachment_notice ?? null).toBeNull(); // the local coder keeps everything in the home: no provider to name
    rig.agent.finishAll();
    await until(() => rig.agent.calls.length === 2);
    expect(rig.agent.calls[1]!.message).toContain("second");
    expect(rig.agent.calls[1]!.message).toContain("docs/a.md");
    rig.agent.finishAll(); await idle(client, id);
  });
});

describe("kept attachments and workers", () => {
  test("a saved attachment set survives a reload from disk until it is forgotten (a restart keeps a waiting message's pictures)", () => {
    saveAttachments("csess-t1", "q-test1", [{ kind: "image", name: "a.png", mime: "image/png", data: PNG, bytes: 70 }]);
    expect(loadAttachments("csess-t1", "q-test1")).toEqual([{ kind: "image", name: "a.png", mime: "image/png", data: PNG, bytes: 70 }]);
    forgetAttachments("csess-t1", "q-test1"); expect(loadAttachments("csess-t1", "q-test1")).toBeUndefined();
  });
  test("only Claude Code and Codex take blocks; Claude API and the local coder get no provider label for files they only see by name", () => {
    expect(takesBlocks("claude-code") && takesBlocks("codex")).toBe(true);
    expect(takesBlocks("claude-api") || takesBlocks("local")).toBe(false);
    expect(attachmentNoticeFor("claude-api")).toBeNull(); expect(attachmentNoticeFor("codex")).toContain("OpenAI");
  });
  test("a folder named ..foo is inside the work folder; the link is a proper file URL", async () => {
    expect(fileOutsideFolder("/tmp", "..foo/x.txt")).toBe(false);
    const { mkdtempSync, mkdirSync: mk, writeFileSync: wf, realpathSync } = await import("node:fs"); const { tmpdir } = await import("node:os");
    const ws = realpathSync(mkdtempSync(join(tmpdir(), "att-url-"))); mk(join(ws, "my dir")); wf(join(ws, "my dir", "a b.bin"), Buffer.from([0, 1, 2]));
    const [block] = await attachmentBlocks(ws, [{ kind: "file", name: "a b.bin", path: "my dir/a b.bin" }]);
    expect(block).toMatchObject({ type: "resource_link", uri: expect.stringContaining("my%20dir/a%20b.bin") });
  });
});

describe("nothing attached is lost silently", () => {
  const FILE = { kind: "file", name: "a.md", path: "docs/a.md" };
  async function localSession(over: Parameters<typeof startRig>[0] = {}) {
    const rig = startRig(over); restore = rig.restore; const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const { id } = (await (await client.post("/api/code/sessions", input({ mode: "ask" }))).json()) as { id: string };
    return { rig, client, id };
  }
  test("Retry runs the failed message again with the same attachments", async () => {
    const { rig, client, id } = await localSession({ fail: true });
    await client.post(`/api/code/sessions/${id}/messages`, { text: "first try", attachments: [FILE] });
    await until(() => rig.agent.calls.length === 1); rig.agent.finishAll();
    await until(async () => ((await (await client.get(`/api/code/sessions/${id}`)).json()) as { session: { state: string } }).session.state === "failed");
    expect((await client.post(`/api/code/sessions/${id}/retry`, {})).status).toBe(202);
    await until(() => rig.agent.calls.length === 2);
    expect(rig.agent.calls[1]!.message).toContain("docs/a.md");
    rig.agent.finishAll(); await idle(client, id);
  });
  test("a waiting message keeps its attachments across a hub restart", async () => {
    const { rig, client, id } = await localSession();
    await client.post(`/api/code/sessions/${id}/messages`, { text: "running" });
    await client.post(`/api/code/sessions/${id}/messages`, { text: "waiting", attachments: [FILE] });
    __resetCodingTurnsForTests(); setCodingRuntime({ agent: rig.agent.agent, sandbox: rig.sandbox.sandbox }); // the restart: turns are gone and boot wires the runtime again; the waiting message is still in the database
    await client.post(`/api/code/sessions/${id}/messages`, { text: "after restart" });
    await until(() => rig.agent.calls.some((c) => c.message.includes("waiting")));
    expect(rig.agent.calls.find((c) => c.message.includes("waiting"))!.message).toContain("docs/a.md");
    rig.agent.finishAll(); await idle(client, id);
  });
});

describe("Pause, purge and the person's removal", () => {
  const PIC = [{ kind: "image" as const, name: "a.png", mime: "image/png", data: PNG, bytes: 70 }];
  test("Pause keeps a waiting message's attachments for Resume", async () => {
    const rig = startRig(); restore = rig.restore; const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const sage = db.select().from(people).where(eq(people.displayName, "Sage")).get() as never;
    const { id } = (await (await client.post("/api/code/sessions", input({ mode: "ask" }))).json()) as { id: string };
    await client.post(`/api/code/sessions/${id}/messages`, { text: "running" });
    await client.post(`/api/code/sessions/${id}/messages`, { text: "waiting", attachments: [{ kind: "file", name: "a.md", path: "docs/a.md" }] });
    expect(pauseSession(sage, id)).toBe("pausing"); rig.agent.finishAll();
    await until(() => loadAttachments(id, "held") !== undefined);
    expect(loadAttachments(id, "q-x")).toBeUndefined();
    const transcript = JSON.stringify(await (await client.get(`/api/code/sessions/${id}/messages`)).json());
    expect(transcript).toContain('"type":"attachment"'); expect(transcript).toContain("a.md");
    await until(async () => ((await (await client.get(`/api/code/sessions/${id}`)).json()) as { session: { state: string } }).session.state === "paused");
    expect(resumeSession(sage, id)).not.toBeNull();
    await until(() => rig.agent.calls.some((c) => c.message.includes("Continue where you left off")));
    expect(rig.agent.calls.find((c) => c.message.includes("Continue"))!.message).toContain("docs/a.md");
    expect(loadAttachments(id, "held")).toBeUndefined();
    rig.agent.finishAll(); await idle(client, id);
  });
  test("deleting a person removes their saved attachments and leaves everyone else's", () => {
    const rig = startRig(); restore = rig.restore;
    const admin = owner(); const target = person("adult"); const other = person("adult");
    const a = createCodingSession(target, input()); const b = createCodingSession(other, input());
    saveAttachments(a.id, "last", PIC); saveAttachments(b.id, "last", PIC);
    expect(deletePerson(admin, target.id).ok).toBe(true);
    expect(loadAttachments(a.id, "last")).toBeUndefined(); expect(loadAttachments(b.id, "last")).toHaveLength(1);
  });
  test("the final purge of a trashed session removes its saved attachments; a plain delete keeps Retry's copy for a restore", async () => {
    const rig = startRig(); restore = rig.restore;
    const actor = person("adult"); const s = createCodingSession(actor, input());
    saveAttachments(s.id, "last", PIC);
    await deleteCodingSession(actor, s.id);
    expect(loadAttachments(s.id, "last")).toHaveLength(1);
    expect(trashProvider("coding_session")!.purge(actor, s.id)).toBe(true);
    expect(loadAttachments(s.id, "last")).toBeUndefined();
  });
});
