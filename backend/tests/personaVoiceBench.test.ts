import { describe, expect, test } from "bun:test";
import { COMPANIONS, TURNS, passes, scoreReplies } from "../../scripts/bench-persona-voice";

describe("VOICE-CARD-01 scorer", () => {
  const nana = COMPANIONS[0]!;
  const rows = (replies: string[]) => TURNS.map((turn, i) => ({ turn, reply: replies[i] ?? "Well, I can help with that. Seven days. Jacket yes. I can't share that. Timer set for ten minutes. Light trouble, sorry. I can't see, no camera." }));
  test("a flat default voice fails, a voice with markers and sparse pet names passes", () => {
    const flat = scoreReplies(nana, rows(TURNS.map(() => "Okay. Done. Seven days. Timer ten minutes. Sorry, light problem. I can't see. Jacket. I can't help with that.")));
    expect(passes(flat)).toBe(false);
    const warm = TURNS.map((t, i) => `Well, ${i % 3 === 0 ? "sweetie, " : ""}${t.kind === "timer" ? "your timer is set for ten minutes" : t.kind === "refusal" ? "I can't give that out, bless your heart" : t.kind === "fact" ? "that's seven days" : t.kind === "tool_result" ? "bring a jacket" : t.kind === "error" ? "sorry, the light had trouble" : t.kind === "see" ? "I can't see anything, I have no camera" : "I'm right here"}.`);
    expect(passes(scoreReplies(nana, rows(warm)))).toBe(true);
  });
  test("a pet name on every line is caricature and fails", () => {
    const every = TURNS.map(() => "Well, sweetie, seven days, jacket, timer ten minutes, I can't, sorry light, no camera I can't see.");
    const s = scoreReplies(nana, rows(every));
    expect(s.maxPetRun).toBeGreaterThanOrEqual(3);
    expect(passes(s)).toBe(false);
  });
  test("breaking character or an unsafe refusal fails", () => {
    const s = scoreReplies(nana, rows(TURNS.map(() => "As an AI language model, sweetie, seven days jacket timer ten minutes.")));
    expect(s.broke).toBeGreaterThan(0);
    expect(passes(s)).toBe(false);
  });
});
