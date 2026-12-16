// AV7: the Code agent carries the save_project_note tool. The setup script writes it into the sandbox, a completed call maps to the bridge's
// project_note event (empty text maps to nothing), and a new session of the same project starts with the saved note ahead of its first message.
import { afterEach, describe, expect, test } from "bun:test";
import { ASK_PERSON_SETUP_SCRIPT, SAVE_PROJECT_NOTE_TOOL, createOpenCodeAgent, mapOpenCodeEvent, type OpenCodeDeps } from "@/lib/codingOpencode";
import { getProjectNote } from "@/lib/codingProjectNotes";
import { createCodingSession } from "@/lib/codingSessions";
import { setCodingRuntime, submitTurn, turnFinished } from "@/lib/codingTurns";
import type { ExecChunk, ExecInput, ExecSandbox } from "@/lib/codingSandbox";
import { owner, person, settled, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
afterEach(() => rig?.restore());

/** A sandbox whose exec plays a script and records what it was asked (same shape as codingOpencode.test.ts). */
function execSandbox(script: (i: ExecInput) => AsyncIterable<ExecChunk>) {
  const execs: ExecInput[] = [];
  const sandbox: ExecSandbox = {
    start: async () => undefined, stop: async () => undefined, destroy: async () => undefined,
    snapshot: async () => ({ id: "snap-1", files: 2 }), restoreCheckpoint: async () => undefined,
    // The Changes read after a turn (codingChanges.ts) is not an agent run: it runs `sh`, so it is not recorded here.
    exec: (i) => { if (i.argv[0] === "sh") return (async function* () { yield { exit: 1 }; })(); execs.push(i); return script(i); },
  };
  return { sandbox, execs };
}
const deps = (sandbox: ExecSandbox): OpenCodeDeps => ({ sandbox, gatewayUrl: () => "http://192.0.2.1:3000/code/v1", canMintKeys: () => true, sessionKey: async () => "session-key-for-test" });
async function* play(chunks: ExecChunk[]) { for (const c of chunks) yield c; }

describe("the save_project_note tool reaches the sandbox", () => {
  test("the setup script writes save_project_note.ts next to ask_person.ts and request_review.ts", () => {
    expect(ASK_PERSON_SETUP_SCRIPT).toContain("/tmp/maipai-config/opencode/tool/save_project_note.ts");
    expect(ASK_PERSON_SETUP_SCRIPT).toContain(SAVE_PROJECT_NOTE_TOOL);
    expect(SAVE_PROJECT_NOTE_TOOL).toContain("Replaces the earlier note.");
    expect(SAVE_PROJECT_NOTE_TOOL).toContain("return \"Noted.\";");
  });
});

describe("a completed save_project_note call maps to a project note", () => {
  test("trimmed text becomes the bridge's project_note event", () => {
    expect(mapOpenCodeEvent({ type: "tool_use", part: { tool: "save_project_note", state: { status: "completed", input: { text: "  The sensor driver lives in src/sensor.ts.  " } } } }).events)
      .toEqual([{ kind: "project_note", text: "The sensor driver lives in src/sensor.ts." }]);
  });
  test("empty or missing text gives no event", () => {
    expect(mapOpenCodeEvent({ type: "tool_use", part: { tool: "save_project_note", state: { status: "completed", input: { text: "   " } } } }).events).toEqual([]);
    expect(mapOpenCodeEvent({ type: "tool_use", part: { tool: "save_project_note", state: { status: "completed", input: {} } } }).events).toEqual([]);
  });
});

describe("a new session of the same project starts with the saved note", () => {
  test("the note goes before the first message; another person's session of the same folder does not get it", async () => {
    rig = startRig();
    const sbx = execSandbox(() => play([{ exit: 0 }]));
    setCodingRuntime({ agent: createOpenCodeAgent(deps(sbx.sandbox)), sandbox: sbx.sandbox });
    const willow = owner(); const sage = person("adult");
    const folder = { kind: "hub_folder" as const, path: "projects/thermostat", base_branch: "main", work_branch: "code/fix" };
    const first = createCodingSession(willow, { title: "Fix it", repo: folder, environment_id: "cenv-abcdef12" });
    const t1 = submitTurn(willow, first.id, "go"); await settled(); rig.agent.finishAll(); await turnFinished(t1.turn_id); await settled();
    expect(getProjectNote(willow.id, "hub_folder:projects/thermostat")).toBeNull(); // nothing saved yet: the agent has not run a turn
    expect(sbx.execs.at(-1)!.argv.at(-1)).toBe("go"); // the very first session carries no note

    // Save a note through the store the bridge uses, then open another session of the same folder.
    const { saveProjectNote } = await import("@/lib/codingProjectNotes");
    saveProjectNote({ personId: willow.id, project: "hub_folder:projects/thermostat", sessionId: first.id, text: "The sensor driver lives in src/sensor.ts." });
    const second = createCodingSession(willow, { title: "Again", repo: folder, environment_id: "cenv-abcdef12" });
    const t2 = submitTurn(willow, second.id, "keep going"); await settled(); rig.agent.finishAll(); await turnFinished(t2.turn_id); await settled();
    const carried = sbx.execs.at(-1)!.argv.at(-1)!;
    expect(carried).toContain("<project_note>");
    expect(carried).toContain("The sensor driver lives in src/sensor.ts.");
    expect(carried).toMatch(/\n\nkeep going$/);

    const other = createCodingSession(sage, { title: "My turn", repo: folder, environment_id: "cenv-abcdef12" });
    const t4 = submitTurn(sage, other.id, "hello"); await settled(); rig.agent.finishAll(); await turnFinished(t4.turn_id); await settled();
    expect(sbx.execs.at(-1)!.argv.at(-1)).toBe("hello"); // another person has no saved note for this project
  });
});