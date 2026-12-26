import { afterEach, describe, expect, mock, test } from "bun:test";
import { codeApi } from "@/apps/code/codeApi";
import { pickToCreateFields, workerRoute } from "./composerPick";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
const sent: Array<{ url: string; body: { session: Record<string, unknown> } }> = [];
const serve = () => {
  sent.length = 0;
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: String(input), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return Promise.resolve(Response.json({ coding_session_id: "cs-1" }));
  }) as unknown as typeof fetch;
};

describe("S1: the picker choice reaches the real create call", () => {
  test("an outside worker sends worker, model_id, effort and the mode", () => {
    const fields = pickToCreateFields({ choice: { kind: "code", agent: "claude-code", model: "opus-5.5", effort: "high" }, permission: "plan" });
    expect(fields).toEqual({ worker: "claude-code", model_id: "opus-5.5", effort: "high", mode: "plan" });
  });
  test("the local coder sends no worker, its level is the tier", () => {
    const fields = pickToCreateFields({ choice: { kind: "code", agent: "local", model: "boost", effort: "medium" }, permission: "auto_edit" });
    expect(fields).toEqual({ tier: "boost", mode: "auto_edit" });
  });
  test("a chat or auto choice sends nothing about a worker", () => {
    expect(pickToCreateFields({ choice: { kind: "auto" }, permission: "ask" })).toEqual({ mode: "ask" });
  });
  test("each worker is a route name", () => {
    expect(workerRoute("claude-code")).toBe("claude-code");
    expect(workerRoute("codex")).toBe("codex");
    expect(workerRoute("local")).toBeNull();
  });
  test("createForConversation puts the fields in the session body", async () => {
    serve();
    await codeApi.createForConversation("conv-1", { title: "t", tier: "standard", mode: "plan", firstTask: "go", worker: "codex", modelId: "gpt-x", effort: "low" });
    const session = sent[0]!.body.session;
    expect(session.worker).toBe("codex");
    expect(session.model_id).toBe("gpt-x");
    expect(session.effort).toBe("low");
  });
  test("a local create adds no new fields", async () => {
    serve();
    await codeApi.createForConversation("conv-1", { title: "t", tier: "standard", mode: "ask", firstTask: "go" });
    const session = sent[0]!.body.session;
    expect("worker" in session || "model_id" in session || "effort" in session).toBe(false);
  });
});
