// Codex row 15: a picture and a file attached to a turn reach the adapter as an image block and a file block after the text
// (the recorded adapter says promptCapabilities image and embeddedContext).
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codexRig, FIXTURES } from "./fixture";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
describe("Codex row 15: attachments", () => {
  test("the recorded adapter takes pictures and embedded files", () => {
    expect(readFileSync(join(FIXTURES, "start.ndjson"), "utf8")).toContain('"promptCapabilities":{"embeddedContext":true,"image":true}');
  });
  test("a picture and a file arrive after the text as an image block and a resource block", async () => {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), "codex-row15-")));
    writeFileSync(join(folder, "notes.md"), "# Notes\nUse tabs.\n");
    const rig = codexRig("start", { workspaceOf: () => folder });
    await rig.agent.runTurn({ sessionId: "csess-codex1", turnId: "turn-1", tier: "standard", message: "look at these", attachments: [{ kind: "image", name: "shot.png", mime: "image/png", data: PNG, bytes: 70 }, { kind: "file", name: "notes.md", path: "notes.md" }], signal: new AbortController().signal, host: rig.host });
    const prompt = rig.sent().find((m) => m.method === "session/prompt").params.prompt as any[];
    expect(prompt[0]).toMatchObject({ type: "text", text: "look at these" });
    expect(prompt.find((b) => b.type === "image")).toMatchObject({ mimeType: "image/png", data: PNG });
    const file = prompt.find((b) => b.type === "resource");
    expect(file.resource.text).toContain("Use tabs.");
    expect(file.resource.uri).toBe(`file://${join(folder, "notes.md")}`);
    expect(prompt.indexOf(file)).toBeGreaterThan(0);
  }, 30_000);
  test("a file that is gone is named in a text block and the turn still runs", async () => {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), "codex-row15b-")));
    const rig = codexRig("start", { workspaceOf: () => folder });
    await rig.agent.runTurn({ sessionId: "csess-codex1", turnId: "turn-1", tier: "standard", message: "go", attachments: [{ kind: "file", name: "gone.md", path: "gone.md" }], signal: new AbortController().signal, host: rig.host });
    const prompt = rig.sent().find((m) => m.method === "session/prompt").params.prompt as any[];
    expect(prompt[1].type).toBe("text"); expect(prompt[1].text).toContain("gone.md");
  }, 30_000);
});
