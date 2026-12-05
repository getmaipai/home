import { describe, expect, test } from "bun:test";
import { planClips } from "./planClips";

describe("planClips", () => {
  test("turns a script into titled clips and spans lines using film limits", async () => {
    const result = await planClips("A paper boat drifts through the rain.", async () => ({ ok: true, text: JSON.stringify({ clips: [{ title: "The boat", prompt: "A paper boat drifting through a rainy street", seconds: 4 }] }) }));
    expect(result).toEqual([{ title: "The boat", prompt: "A paper boat drifting through a rainy street", seconds: 4 }]);
  });
});
