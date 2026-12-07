// BROWSER-TOOL-01b part 2: the `browser` tool's wiring into the turn machine: the offer gate, the spec, the registry entry.
import { beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "../../../tests/reset-db";
import { resolveTurnBudget, withTurnToolGates } from "./budget";
import { VIRTUAL_TOOL_REGISTRY } from "../projects/tool";
import { toolSpecFor } from "./nodes/model";
import { browserToolSpec } from "../stack/browserTool";
import type { TurnState } from "./contract";

beforeEach(() => { resetDb(); });

describe("BROWSER-TOOL-01b turn wiring", () => {
  test("withTurnToolGates offers browser only when browserOk is true", () => {
    const base = resolveTurnBudget("qwen3-8b-instruct-q4-k-m", "adult");
    // The gates in call order: answerImages, pictures, videos, music, musicEdit, itemRef, musicBand, videoEdit, musicObject,
    // writingFormat, editPicture, voiceover, film, house, uptime, inspiredVoice, referenceVideo, scene, songName, impression,
    // videoFrameToPicture, musicSong, musicMinorEdit, mail, browser.
    const gates = (browserOk: boolean) => [false, false, false, false, false, false, false, false, null, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false, browserOk] as const;
    const offered = withTurnToolGates(base, ...gates(true)).tools_offered;
    expect(offered).toContain("browser");
    expect(withTurnToolGates(base, ...gates(false)).tools_offered).not.toContain("browser");
  });

  test("toolSpecFor gives the browser spec only when the turn was offered it", () => {
    expect(toolSpecFor("browser", "adult", undefined)).toBeNull();
    expect(toolSpecFor("browser", "adult", { browserAllowed: false } as unknown as TurnState)).toBeNull();
    const spec = toolSpecFor("browser", "adult", { browserAllowed: true } as unknown as TurnState);
    expect(spec).not.toBeNull();
    expect(spec!.id).toBe("browser");
    expect(spec!.description).toBe(browserToolSpec().description);
  });

  test("the virtual registry holds one browser entry behind the browserAllowed gate", () => {
    const entries = VIRTUAL_TOOL_REGISTRY.filter((tool) => tool.id === "browser");
    expect(entries.length).toBe(1);
    expect(entries[0]!.offer).toMatchObject({ mode: "conditional", gate: "browserAllowed", bench_row: "browser-tool", priority: 4 });
  });
});
