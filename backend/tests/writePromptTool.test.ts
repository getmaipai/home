// WRITE-PROMPT-CHAT-01: the model-callable `write_prompt` chat tool reuses `writePrompt` unchanged. An idea becomes one written paragraph the
// model shows for approval; written text and typed words pass `promptCheck` like typed text; a failure is a failed outcome, never a thrown error.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { owner, child } from "./support/testAuth";
import { __setWriterRunnerForTests } from "@/lib/media/promptWriter";
import { WRITE_PROMPT_TOOL_ID, runWritePromptTool, writePromptToolSpec } from "@/lib/media/writePromptTool";
import { withTurnToolGates, resolveTurnBudget } from "@/lib/turnMachine/budget";
import { toolSpecFor } from "@/lib/turnMachine/nodes/model";
import { CATALOG } from "@/lib/modelCatalog";

beforeEach(() => resetDb());
afterEach(() => __setWriterRunnerForTests(null));

describe("write_prompt chat tool", () => {
  test("the spec asks for an idea and tells the model to show the text before anything is made", () => {
    const spec = writePromptToolSpec();
    expect(spec.id).toBe(WRITE_PROMPT_TOOL_ID);
    expect((spec.args as { required: string[] }).required).toEqual(["kind", "idea"]);
    expect(spec.description).toContain("finished prompt");
  });
  test("an idea only: the written paragraph comes back as text, with the idea and shot chips in the brief, and nothing is made", async () => {
    const { row } = await owner();
    let brief = "";
    __setWriterRunnerForTests(async (messages) => { brief = messages.map((m) => m.content).join("\n"); return { ok: true, text: "A small terrier runs along a quiet beach at dawn." }; });
    const out = await runWritePromptTool(row, { kind: "video", idea: "a dog runs", shots: ["slow dolly"], seconds: 8 }, "c1");
    expect(out.status).toBe("succeeded");
    const text = out.result?.reply?.text ?? "";
    expect(text).toContain("A small terrier runs along a quiet beach at dawn.");
    expect(text.toLowerCase()).toContain("not made yet");
    expect((out.result?.data as { writtenPrompt?: string }).writtenPrompt).toBe("A small terrier runs along a quiet beach at dawn.");
    expect(brief).toContain("a dog runs");
    expect(brief).toContain("slow dolly");
    expect(brief).toContain("8 seconds");
  });
  test("a person's typed words that a child may not have are refused before the writer runs", async () => {
    const { client: ownerClient } = await owner();
    const { row } = await child(ownerClient);
    let ran = false;
    __setWriterRunnerForTests(async () => { ran = true; return { ok: true, text: "A dog runs." }; });
    const out = await runWritePromptTool(row, { kind: "video", idea: "a naked woman in a bedroom, explicit sex scene" }, "c2");
    expect(out.status).toBe("failed");
    expect(ran).toBe(false);
  });
  test("written text a child may not have is refused like typed text", async () => {
    const { client: ownerClient } = await owner();
    const { row } = await child(ownerClient);
    __setWriterRunnerForTests(async () => ({ ok: true, text: "A naked woman poses in a bedroom, explicit sex scene." }));
    const out = await runWritePromptTool(row, { kind: "video", idea: "a dog runs" }, "c3");
    expect(out.status).toBe("failed");
    expect(out.result?.reply?.text ?? "").not.toContain("naked");
  });
  test("a writer that is not ready is a failed outcome, never a thrown error", async () => {
    const { row } = await owner();
    __setWriterRunnerForTests(async () => ({ ok: false, unavailable: true }));
    const out = await runWritePromptTool(row, { kind: "video", idea: "a dog runs" }, "c4");
    expect(out.status).toBe("failed");
    __setWriterRunnerForTests(async () => { throw new Error("engine fell over"); });
    const thrown = await runWritePromptTool(row, { kind: "image", idea: "a dog runs" }, "c5");
    expect(thrown.status).toBe("failed");
  });
  test("bad arguments are a failed outcome", async () => {
    const { row } = await owner();
    const out = await runWritePromptTool(row, { kind: "song", idea: "x" }, "c6");
    expect(out.status).toBe("failed");
  });
});

describe("write_prompt offer", () => {
  const model = CATALOG.find((m) => m.role === "chat")!;
  const base = () => resolveTurnBudget(model.id, "adult");
  test("offered only with a picture or video tool, and never perturbs the other tools", () => {
    const off = withTurnToolGates(base(), false, false, false).tools_offered;
    expect(off).not.toContain(WRITE_PROMPT_TOOL_ID);
    const videos = withTurnToolGates(base(), false, false, true).tools_offered;
    const pictures = withTurnToolGates(base(), false, true, false).tools_offered;
    expect(videos).toContain(WRITE_PROMPT_TOOL_ID);
    expect(pictures).toContain(WRITE_PROMPT_TOOL_ID);
  });
  test("its spec is withheld when the turn's state does not allow it", () => {
    expect(toolSpecFor(WRITE_PROMPT_TOOL_ID, "adult", undefined)).toBeNull();
  });
});
