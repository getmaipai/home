import { describe, expect, test } from "bun:test";
import { contextToMessages, PROMPT_PART_ORDER } from "../src/lib/turnMachine/messages";
import { DEFAULT_PERSONA } from "../src/lib/persona";
import type { ContextItem } from "../src/lib/turnMachine/contract";

// OPS-12: how much of a turn prompt is a byte-identical prefix from one turn of a conversation to the next.
// That shared prefix is what the engine's prompt cache can reuse.
const persona = DEFAULT_PERSONA;
const person = { id: "person-1", name: "Jesse" } as never;
const plan = { age_band: "adult", moves: {}, max_sentences: 2, playfulness: "allowed" } as never;
const signal = { primary_act: "inform", expressed_emotion: "neutral", emotion_intensity: "low", wants_advice: "no", target: "self" } as never;

type Win = { role: "user" | "assistant"; text: string };
function windowItems(turns: Win[]): ContextItem[] {
  return turns.map((t, i) => ({ id: `window-${t.role}-${i}`, source: "window", text: t.text }) as ContextItem);
}
function build(turns: Win[], utterance: string, clock: string, memory: string): ReturnType<typeof contextToMessages> {
  const context: ContextItem[] = [
    ...windowItems(turns),
    { id: "clock-1", source: "clock", text: clock } as ContextItem,
    { id: "memory-1", source: "memory", text: memory, at: "2026-12-20", about: "Jesse" } as ContextItem,
  ];
  return contextToMessages(context, utterance, persona, plan, signal, "written", [], false, "", "Jesse", "", undefined, person);
}
const flat = (messages: ReturnType<typeof contextToMessages>): string[] => messages.map((m) => `${m.role}\n${String(m.content)}\n`);
function sharedPrefixBytes(a: string[], b: string[]): number {
  const left = a.join(""); const right = b.join("");
  const enc = new TextEncoder();
  const l = enc.encode(left); const r = enc.encode(right);
  let n = 0;
  while (n < l.length && n < r.length && l[n] === r[n]) n++;
  return n;
}

describe("OPS-12 prompt cache layout, measured", () => {
  const history: Win[] = [
    { role: "user", text: "What is a good tea for the evening?" },
    { role: "assistant", text: "Chamomile is a calm choice." },
  ];
  // Turn 1 asks the second question with the history above; turn 2 adds that question and its answer to the window and asks a third.
  const first = build(history, "And one without caffeine?", "It is 9:00 AM.", "Likes tea.");
  const second = build([...history, { role: "user", text: "And one without caffeine?" }, { role: "assistant", text: "Rooibos has none." }], "Thanks, any with honey?", "It is 9:05 AM.", "Likes tea and honey.");

  test("the system message and the replayed window are the shared prefix; the clock and recalled facts never move into it", () => {
    const a = flat(first); const b = flat(second);
    expect(a[0]).toBe(b[0]);
    expect(a[1]).toBe(b[1]);
    expect(a[2]).toBe(b[2]);
    expect(a[0]).not.toContain("9:00");
    expect(a[0]).not.toContain("Likes tea");
    expect(a[0]).not.toMatch(/\b20\d\d-\d\d-\d\d\b/);
  });

  test("reports the cacheable share of the prompt as a number", () => {
    const a = flat(first); const b = flat(second);
    const bytesA = new TextEncoder().encode(a.join("")).length;
    const bytesB = new TextEncoder().encode(b.join("")).length;
    const shared = sharedPrefixBytes(a, b);
    const shareOfFirst = shared / bytesA;
    const shareOfSecond = shared / bytesB;
    console.log(`OPS-12 prefix: shared ${shared} bytes, ${(shareOfFirst * 100).toFixed(1)}% of turn 1 prompt (${bytesA} bytes), ${(shareOfSecond * 100).toFixed(1)}% of turn 2 prompt (${bytesB} bytes)`);
    // The prefix is exactly the system message plus the replayed window, plus the "user\n" role line the next message starts with.
    const enc = (s: string) => new TextEncoder().encode(s).length;
    expect(shared).toBe(enc(a[0]! + a[1]! + a[2]!) + enc("user\n"));
    expect(shareOfFirst).toBeGreaterThan(0.4);
  });

  test("the share grows with the conversation: ten earlier exchanges", () => {
    const long: Win[] = [];
    for (let i = 0; i < 10; i++) {
      long.push({ role: "user", text: `Question ${i}: what should I know about topic number ${i} for the week ahead?` });
      long.push({ role: "assistant", text: `Answer ${i}: here is a short, plain explanation of topic number ${i} with one practical step.` });
    }
    const a = flat(build(long, "Anything else?", "It is 9:00 AM.", "Likes tea."));
    const b = flat(build([...long, { role: "user", text: "Anything else?" }, { role: "assistant", text: "No, that covers it." }], "Thanks.", "It is 9:05 AM.", "Likes tea."));
    const total = new TextEncoder().encode(a.join("")).length;
    const shared = sharedPrefixBytes(a, b);
    console.log(`OPS-12 prefix with 10 earlier exchanges: shared ${shared} bytes, ${((shared / total) * 100).toFixed(1)}% of the prompt (${total} bytes)`);
    expect(shared / total).toBeGreaterThan(0.7);
  });

  test("the shared prefix does not change when only the volatile parts change", () => {
    const other = build(history, "And one without caffeine?", "It is 11:30 PM on Friday.", "Likes coffee.");
    const shared = sharedPrefixBytes(flat(first), flat(other));
    const prefixOnly = new TextEncoder().encode(flat(first).slice(0, 3).join("")).length;
    expect(shared).toBeGreaterThanOrEqual(prefixOnly);
  });

  test("the documented order of prompt parts is the order in the built prompt", () => {
    const messages = build(history, "And one without caffeine?", "It is 9:00 AM.", "Likes tea.");
    expect(messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    const last = String(messages.at(-1)!.content);
    const at = (needle: string): number => last.indexOf(needle);
    expect(PROMPT_PART_ORDER).toEqual(["system prefix", "replayed window", "memory", "other labelled context", "clock", "plan line", "the person's words"]);
    expect(at("Likes tea.")).toBeGreaterThan(-1);
    expect(at("Likes tea.")).toBeLessThan(at("It is 9:00 AM."));
    expect(at("It is 9:00 AM.")).toBeLessThan(at("How to answer this one:"));
    expect(at("How to answer this one:")).toBeLessThan(at("The person's words:"));
  });
});
