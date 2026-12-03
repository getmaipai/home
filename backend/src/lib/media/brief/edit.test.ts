import { describe, expect, test } from "bun:test";
import { buildEditBrief, instructionFor, videoChangeFor, argsWithEditBrief } from "./edit";
import { verifyBrief } from "./verify";
import { editVideoArgs } from "@/lib/videos/editTool";

const base = (words: string, media: "picture" | "video" = "picture", answer?: string, chosen: { id: string; name: string }[] = []) => buildEditBrief({ words, media, answer, chosen, lane: "adult" });
const context = (brief: ReturnType<typeof base>["brief"]) => ({ verbatim: brief.verbatim, castLooks: {}, missing: [], level: "middle" as const, seconds: brief.format.seconds, speechAsked: false, musicAsked: false, door: () => null });

describe("edit briefs", () => {
  test("e01 asks one cooler question and resolves answers and skip", () => {
    const ask = base("make it cooler");
    expect(ask.brief.edit?.target_aspect).toBeNull(); expect(ask.brief.question?.asked).toBe(true);
    expect(ask.brief.question?.options).toEqual(["Cooler colors", "A more stylish look", "Faster and punchier"]); expect(ask.reading).toBeNull();
    const answer = base("make it cooler", "picture", "Cooler colors");
    expect(answer.brief.edit).toMatchObject({ target_aspect: "color", amount: "moderate", keep: ["the person", "pose", "framing", "shapes and objects"] });
    expect(answer.reading).toBe("Cooler colors. Everything else stays: the person, pose, framing and shapes and objects.");
    expect(base("make it cooler", "picture", "Skip, you choose").reading).toStartWith("Cooler colors.");
    expect(base("make it cooler", "picture", "A more stylish look").brief.edit?.target_aspect).toBe("style");
  });
  test("e04 vague wish asks and skip chooses sharpness", () => {
    expect(base("fix it").brief.question?.options).toEqual(["Make it clearer", "Fix the light", "Fix the framing"]);
    expect(base("fix it", "picture", "skip").brief.edit?.target_aspect).toBe("sharpness");
  });
  test("e02 light has exact reading and neutral instruction", () => {
    const result = base("make it brighter");
    expect(result.pending).toBe(false); expect(result.brief.edit).toMatchObject({ target_aspect: "light", amount: "moderate" });
    expect(result.reading).toBe("Brighter light. Everything else stays: the person, pose, framing and background.");
    expect(instructionFor(result.brief)).toBe("Make the light brighter, keeping the person, pose, framing and background the same.");
  });
  test("e03 removes a named object and retains identity", () => {
    const result = base("take off his hat");
    expect(result.brief.edit).toMatchObject({ target_aspect: "object", keep: ["face", "hair shape", "pose", "background"] });
    expect(result.reading).toBe("Remove the hat. Everything else stays: face, hair shape, pose and background.");
  });
  test("ed01 asks how much to trim and keeps timeline choice pending", () => {
    expect(base("cut the boring start", "video").brief.question?.options).toEqual(["First 2 seconds", "First 5 seconds", "Let me pick on the timeline"]);
    expect(base("cut the boring start", "video", "First 5 seconds").brief.edit?.op).toBe("trim_start:5");
    expect(base("cut the boring start", "video", "Let me pick on the timeline").pending).toBe(true);
  });
  test("ed02 maps video style and ed03 resolves the selected person", () => {
    const style = base("make it look like an old film", "video");
    expect(style.brief.edit).toMatchObject({ target_aspect: "style", keep: ["people", "action", "framing", "sound"] }); expect(videoChangeFor(style.brief)).toEqual({ change: "film_look" });
    const words = "put me in instead of Bruno";
    const person = base(words, "video", undefined, [{ id: "b", name: "Bruno" }]);
    expect(person.brief.edit).toMatchObject({ target_aspect: "person", keep: ["scene", "action", "camera"] }); expect(videoChangeFor(person.brief)).toEqual({ change: "swap" });
    expect(base(words, "video").brief.question).toMatchObject({ text: "Which one do you mean?", options: ["Pick from my people", "Upload a photo"] });
  });
  test("video mappings use only declared changes and edit verification requires keep", () => {
    const changes = ["make it brighter", "make it warmer", "make it look vintage", "trim 2 seconds", "put me in", "make it faster", "zoom closer"].map((words) => videoChangeFor(base(words, "video").brief)).filter(Boolean);
    const allowed = editVideoArgs.shape.change.options as readonly string[];
    for (const value of changes) expect(allowed).toContain(value!.change);
    for (const words of ["make it brighter", "make it warmer", "make it look vintage", "trim 2 seconds", "put me in", "make it faster", "zoom closer"]) {
      const brief = base(words, "video").brief;
      expect(verifyBrief(brief, context(brief)).ok).toBe(true);
      expect(verifyBrief({ ...brief, question: null, edit: { ...brief.edit!, keep: [] } }, context(brief)).ok).toBe(false);
    }
  });
  test("brief application adapts picture and video args and otherwise removes brief", () => {
    const picture = base("make it brighter").brief;
    expect(argsWithEditBrief({ prompt: "today", brief: picture }, "picture")).toMatchObject({ prompt: "Make the light brighter, keeping the person, pose, framing and background the same." });
    expect(argsWithEditBrief({ clip: "latest", brief: base("make it look like an old film", "video").brief }, "video")).toMatchObject({ clip: "latest", change: "film_look" });
    expect(argsWithEditBrief({ prompt: "today", brief: { invalid: true } }, "picture")).toEqual({ prompt: "today" });
  });
  test("same input is pure", () => { const input = { words: "make it brighter", media: "picture" as const, lane: "adult" as const }; expect(buildEditBrief(input)).toEqual(buildEditBrief(input)); });
});
