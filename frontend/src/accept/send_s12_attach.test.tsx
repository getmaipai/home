import { afterEach, describe, expect, test } from "bun:test";
import { codeApi } from "@/apps/code/codeApi";
import { sendPayload } from "@/apps/code/CodeThread";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

describe("S12: files travel as attachments, not as text", () => {
  test("uploaded files become attachments and the text has no 'Files I added' line", () => {
    const sent = sendPayload("look at these", [{ id: "uploads/a.png", name: "a.png" }, { id: "uploads/b.txt", name: "b.txt" }])!;
    expect(sent.text).toBe("look at these");
    expect(sent.attachments).toEqual([{ kind: "file", name: "a.png", path: "uploads/a.png" }, { kind: "file", name: "b.txt", path: "uploads/b.txt" }]);
  });
  test("text only stays text only; nothing at all sends nothing; files only get a plain line", () => {
    expect(sendPayload("hi", [])).toEqual({ text: "hi" });
    expect(sendPayload("", [])).toBeNull();
    expect(sendPayload("", [{ id: "u/a.txt", name: "a.txt" }])!.text.length).toBeGreaterThan(0);
  });
  test("send posts attachments only when there are some", async () => {
    const bodies: unknown[] = [];
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => { bodies.push(JSON.parse(String(init?.body))); return new Response(JSON.stringify({ turn_id: "t" }), { status: 202, headers: { "content-type": "application/json" } }); }) as typeof fetch;
    await codeApi.send("s1", "plain");
    await codeApi.send("s1", "with", [{ kind: "file", name: "a.txt", path: "u/a.txt" }]);
    expect(bodies).toEqual([{ text: "plain" }, { text: "with", attachments: [{ kind: "file", name: "a.txt", path: "u/a.txt" }] }]);
  });
});
