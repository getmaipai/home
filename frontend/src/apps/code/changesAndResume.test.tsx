// W1-E (C3) and W1-F (SC7), frontend half: the files-changed strip, the Changes link, Resume, and a checkpoint row that says something true. Written first; fails until the code exists.
import { afterEach, describe, expect, mock, test } from "bun:test";
import { toThreadMessages } from "./CodeThread";
import { canResume, changesTabTarget, checkpointLine, stopWords } from "./codeTranscript";
import { codeApi, type CodeMessage } from "./codeApi";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
const msg = (parts: CodeMessage["parts"], role: CodeMessage["role"] = "agent", id = "m1"): CodeMessage => ({ id, seq: 1, role, parts, created_at: "2026-12-15T10:00:00Z" });

describe("the files-changed strip", () => {
  test("a changes part becomes one 'changes' tool part carrying the files and the total", () => {
    const files = [{ path: "src/a.ts", additions: 3, deletions: 1 }];
    const out = toThreadMessages([msg([{ type: "text", text: "Done." }, { type: "changes", files, total: 4 }])], false);
    const content = out[0]!.content as { type: string; toolName?: string; args?: Record<string, unknown> }[];
    const part = content.find((p) => p.toolName === "changes");
    expect(part?.args).toMatchObject({ files, total: 4 });
  });
  test("'All N files' and a row both open the Changes tab, the row at its file", () => {
    expect(changesTabTarget(null)).toEqual({ tab: "changes", path: null });
    expect(changesTabTarget("src/a.ts")).toEqual({ tab: "changes", path: "src/a.ts" });
  });
});

describe("a checkpoint row", () => {
  test("says how many files it saved only when it saved some", () => {
    expect(checkpointLine("Before your message", 0)).toBe("Before your message");
    expect(checkpointLine("Before your message", 3)).toBe("Before your message: 3 files saved");
    expect(checkpointLine("Before your message", 1)).toBe("Before your message: 1 file saved");
  });
});

describe("resume", () => {
  test("offered when the session is idle and the newest agent message ends on a stop", () => {
    expect(canResume("idle", [msg([{ type: "text", text: "x" }], "user", "u"), msg([{ type: "stopped", reason: "user" }])])).toBe(true);
    expect(canResume("idle", [msg([{ type: "stopped", reason: "error", code: "restarted" }])])).toBe(true);
  });
  test("not offered while working, after a normal answer, or with nothing said", () => {
    expect(canResume("working", [msg([{ type: "stopped", reason: "user" }])])).toBe(false);
    expect(canResume("idle", [msg([{ type: "text", text: "All done." }])])).toBe(false);
    expect(canResume("idle", [])).toBe(false);
  });
  test("the stop words point at Resume, and a restart is named", () => {
    expect(stopWords("user")).toContain("Resume");
    expect(stopWords("error", "restarted")).toContain("restarted");
    expect(stopWords("error", "restarted")).toContain("Resume");
  });
  test("the client posts to the resume route", async () => {
    const calls: string[] = [];
    globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => { calls.push(`${init?.method ?? "GET"} ${String(input)}`); return Promise.resolve(Response.json({ turn_id: "ctrn-1", tier: "standard" }, { status: 202 })); }) as unknown as typeof fetch;
    await codeApi.resume("csess-aaaaaa");
    expect(calls).toEqual(["POST /api/code/sessions/csess-aaaaaa/resume"]);
  });
});
