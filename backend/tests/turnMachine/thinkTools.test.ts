// THINK-TOOLS-01 (owner, 2027-01-01): found on the live hub. "Turn off the upstairs hallway light" in Thinking became a web search,
// because a research turn planned its searches before the model ever saw a tool.
import { describe, expect, test } from "bun:test";
import { actionToolsChosen } from "@/lib/turnMachine/research";

const offered = ["websearch", "house", "timer"];
const picks = (calls: Array<{ tool: string; args: unknown }> | null) => async () => calls;

describe("THINK-TOOLS-01: the model may pick a tool before research is planned", () => {
  test("a pick of an action tool is returned, so it runs and research is skipped", async () => {
    const call = { tool: "house", args: { action: "turn_off", targets: [{ name: "Hallway" }] } };
    expect(await actionToolsChosen(picks([call]), offered)).toEqual([call]);
  });
  test("a web search pick, plain text, a failed call and a tool that was not offered all mean research as before", async () => {
    expect(await actionToolsChosen(picks([{ tool: "websearch", args: { expression: "x" } }]), offered)).toBeNull();
    expect(await actionToolsChosen(picks([{ tool: "house", args: {} }, { tool: "websearch", args: {} }]), offered)).toBeNull();
    expect(await actionToolsChosen(picks([]), offered)).toBeNull();
    expect(await actionToolsChosen(picks(null), offered)).toBeNull();
    expect(await actionToolsChosen(async () => { throw new Error("engine down"); }, offered)).toBeNull();
    expect(await actionToolsChosen(picks([{ tool: "unlock_everything", args: {} }]), offered)).toBeNull();
  });
  test("with only the web search offered the model is not asked at all", async () => {
    let asked = 0;
    expect(await actionToolsChosen(async () => { asked += 1; return []; }, ["websearch"])).toBeNull();
    expect(asked).toBe(0);
  });
});
