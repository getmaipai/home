// Claude Code row 15: files and pictures attached to a turn reach the program as its own content blocks (the adapter says it takes
// pictures and embedded files: promptCapabilities image and embeddedContext in the recording).
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claudeApi, fixturePath, until } from "./codingClaudeCodeHarness";
import { input } from "./codingRig";

let restore: (() => void) | null = null;
afterEach(() => { restore?.(); restore = null; });
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

describe("Claude Code row 15: attachments", () => {
  test("the real adapter says it takes pictures and embedded files", () => {
    const init = JSON.parse(readFileSync(fixturePath("start"), "utf8").split("\n")[1]!).m.result;
    expect(init.agentCapabilities.promptCapabilities).toMatchObject({ image: true, embeddedContext: true });
  });
  test("a picture and a file sent with a message arrive in the prompt as an image block and a file block, after the text", async () => {
    const api = await claudeApi("start"); restore = api.restore;
    const { id } = (await (await api.client.post("/api/code/sessions", input({ mode: "ask", worker: "claude-code" }))).json()) as { id: string };
    writeFileSync(join(api.rig.workspace, "notes.md"), "# Notes\nUse tabs.\n");
    const res = await api.client.post(`/api/code/sessions/${id}/messages`, { text: "look at these", attachments: [{ kind: "image", name: "shot.png", mime: "image/png", data: PNG }, { kind: "file", name: "notes.md", path: "notes.md" }] });
    expect(res.status).toBe(202);
    await until(() => api.rig.sent().some((m) => m.method === "session/prompt" && String(m.params.prompt[0].text).includes("look at these")));
    const prompt = api.rig.sent().find((m) => m.method === "session/prompt" && String(m.params.prompt[0].text).includes("look at these"))!.params.prompt as { type: string; mimeType?: string; data?: string; resource?: { text?: string; uri?: string }; uri?: string }[];
    expect(prompt.find((b) => b.type === "image")).toMatchObject({ mimeType: "image/png", data: PNG });
    const file = prompt.find((b) => b.type === "resource" || b.type === "resource_link")!;
    expect(JSON.stringify(file)).toContain("notes.md");
    await until(async () => { const v = (await (await api.client.get(`/api/code/sessions/${id}`)).json()) as { session: { state: string } }; return !["queued", "starting", "working"].includes(v.session.state); }); // the turn ends before the rig is torn down
  });
  test("a file outside the session's own folder is refused with a line that says why", async () => {
    const api = await claudeApi("start"); restore = api.restore;
    const { id } = (await (await api.client.post("/api/code/sessions", input({ mode: "ask", worker: "claude-code" }))).json()) as { id: string };
    const res = await api.client.post(`/api/code/sessions/${id}/messages`, { text: "look", attachments: [{ kind: "file", name: "passwd", path: "../../etc/passwd" }] });
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toMatch(/outside this session's folder/i);
    expect(api.rig.sent().some((m) => m.method === "session/prompt")).toBe(false);
  });
});
