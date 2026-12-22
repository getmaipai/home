import { describe, expect, test } from "bun:test";
import { contextToMessages } from "../src/lib/turnMachine/messages";
import type { ContextItem } from "../src/lib/turnMachine/contract";

describe("turn prompt cache layout", () => {
  test("keeps the stable system prefix byte-identical and appends clock and recalled facts after it", () => {
    const persona = { name: "Sage", voice: "warm", style: "clear" } as never;
    const person = { id: "person-1", name: "Jesse" } as never;
    const plan = { age_band: "adult", moves: {}, max_sentences: 2, playfulness: "allowed" } as never;
    const signal = { primary_act: "inform", expressed_emotion: "neutral", emotion_intensity: "low", wants_advice: "no", target: "self" } as never;
    const context: ContextItem[] = [
      { id: "clock-1", source: "clock", text: "It is 9:00 AM." } as ContextItem,
      { id: "memory-1", source: "memory", text: "Likes tea.", at: "2026-12-20", about: "Jesse" } as ContextItem,
    ];
    const first = contextToMessages(context, "Hi", persona, plan, signal, "written", [], false, "", "Jesse", "", undefined, person);
    const second = contextToMessages(context, "Hi", persona, plan, signal, "written", [], false, "", "Jesse", "", undefined, person);
    expect(first[0]?.role).toBe("system");
    expect(second[0]?.role).toBe("system");
    expect(first[0]?.content).toBe(second[0]?.content);
    const prompt = String(first.at(-1)?.content);
    expect(prompt.indexOf("It is 9:00 AM.")).toBeGreaterThan(-1);
    expect(prompt.indexOf("Likes tea.")).toBeGreaterThan(-1);
    expect(first.indexOf(first[0]!)).toBeLessThan(first.length - 1);
    expect(first[0]?.content).not.toContain("It is 9:00 AM.");
    expect(first[0]?.content).not.toContain("Likes tea.");
  });
});
