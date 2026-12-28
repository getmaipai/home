// DUPLEX-06: a barge-in only pauses a reply until the heard line is judged. A verdict that is not a turn sends the rest again, from the start
// of the sentence that was cut, under a new audio generation and with no new model turn; only a real request ends it.
import { partnerNameFor } from "@/lib/duplexDeps";
import * as duplexDeps from "@/lib/duplexDeps";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { makeRig, type Rig, type SttEvent } from "@/lib/duplexSpokenRig";

const six = ["First sentence ends here.", "Second sentence ends here.", "Third sentence ends here.", "Fourth sentence ends here.", "Fifth sentence ends here.", "Sixth sentence ends here."];
const SENTENCE_BYTES = 2 * 32_000; // two seconds of 16 kHz audio per sentence
const rigs: Rig[] = [];
afterEach(() => { for (const rig of rigs.splice(0)) rig.close(); });

const long = () => ({ async *[Symbol.asyncIterator]() { yield new Int16Array(32_000); } });

/** A six sentence reply, stopped by the robot half way into its second sentence. */
async function talkingRig(): Promise<Rig> {
  const rig = makeRig({ reply: six.join(" "), synth: long }); rigs.push(rig);
  await rig.say("Rivet, tell me six things");
  rig.played(1, 3000);
  return rig;
}

type Message = Rig["sent"][number];
const of = (rig: Rig, type: string) => rig.sent.filter((m) => !(m instanceof Uint8Array) && (m as { type?: string }).type === type) as Extract<Message, { type: string }>[];
const modelTurns = (rig: Rig) => rig.records.filter((r) => r.reason === "model").length;
const generations = (rig: Rig) => of(rig, "audio").map((m) => (m as { generation: number }).generation);

/** Lets the whole buffer go out, then counts the audio bytes sent under the given generation. */
async function bytesOf(rig: Rig, generation: number): Promise<number> {
  await rig.say("", { gapS: 20, events: [] });
  const from = rig.sent.findIndex((m) => !(m instanceof Uint8Array) && (m as { type?: string; generation?: number }).type === "audio" && (m as { generation?: number }).generation === generation);
  if (from < 0) return 0;
  return rig.sent.slice(from).reduce((n, m) => n + (m instanceof Uint8Array ? m.length : 0), 0);
}

// Long enough, with a word boundary late in it, for the policy to stop the reply while the person is still talking.
const talked = (words: string, end: SttEvent[]): { events: SttEvent[][]; gapS: number } => ({
  gapS: 0.1,
  events: [[{ type: "speechStart" }], ...Array<SttEvent[]>(30).fill([]), [{ type: "partial", text: words }], ...Array<SttEvent[]>(5).fill([]), end],
});
const bargeIn = (line: string) => talked(line, [{ type: "speechEnd" }, { type: "final", text: line }]);

describe("duplex resume after a barge-in that was nothing", () => {
  for (const [name, line] of [["a TV line without the robot name", "tonight on channel nine the weather turns cold"], ["a backchannel", "yeah"]] as const) {
    test(`${name} sends the rest again from the cut sentence, with no new model turn`, async () => {
      const rig = await talkingRig();
      await rig.say(line, bargeIn(line));
      expect(of(rig, "flush").length).toBeGreaterThan(0);
      expect(generations(rig)).toEqual([1, 2]);
      expect(await bytesOf(rig, 2)).toBe(5 * SENTENCE_BYTES);
      expect(modelTurns(rig)).toBe(1);
    });
  }

  test("noise that was never heard sends the rest again", async () => {
    const rig = await talkingRig();
    await rig.say("", talked("something over there", [{ type: "speechEnd" }, { type: "unheard" }]));
    expect(generations(rig)).toEqual([1, 2]);
    expect(await bytesOf(rig, 2)).toBe(5 * SENTENCE_BYTES);
  });

  test("a gate-dropped side line does not report listening before the reply finishes", async () => {
    const line = "tonight on channel nine the weather turns cold";
    const original = duplexDeps.makeDuplexDeps;
    const gateSpy = spyOn(duplexDeps, "makeDuplexDeps").mockImplementation(((...args: Parameters<typeof original>) => {
      const deps = original(...args);
      return { ...deps, safetyFirstGate: async ({ text }: { text: string }) => text === line ? "drop" : "allow" };
    }) as typeof original);
    try {
      const rig = await talkingRig();
      await rig.say(line, bargeIn(line));
      expect(of(rig, "transcript").some((m) => (m as { text?: string }).text === line)).toBe(true);
      const states = () => of(rig, "state").map((m) => (m as { value: string }).value);
      expect(states()).not.toContain("listening");
      expect(await bytesOf(rig, 2)).toBe(5 * SENTENCE_BYTES);
      expect(states().at(-1)).toBe("listening");
    } finally { gateSpy.mockRestore(); }
  });

  test("a partial with no final sends the rest again after three quiet seconds", async () => {
    const rig = await talkingRig();
    await rig.say("", talked("just a fragment", [{ type: "speechEnd" }]));
    expect(generations(rig)).toEqual([1]);
    await rig.say("", { gapS: 3, events: [] });
    expect(generations(rig)).toEqual([1, 2]);
  });

  test("a real request ends the reply", async () => {
    const rig = await talkingRig();
    // The partner gate knows the companion by its own name, so this line carries it too.
    const line = `Rivet ${partnerNameFor({ id: "person-marlow" } as never)}, how tall is a redwood tree`;
    await rig.say(line, bargeIn(line));
    expect(modelTurns(rig)).toBe(2);
    expect(await bytesOf(rig, 2)).toBe(6 * SENTENCE_BYTES); // the new reply, not a tail of the old one
  });

  test("what were you saying repeats the whole cut reply with no model turn", async () => {
    const rig = await talkingRig();
    await rig.say("Rivet, how tall is a redwood tree", bargeIn("Rivet, how tall is a redwood tree"));
    const before = of(rig, "transcript").length;
    const record = await rig.say("Rivet, what were you saying", { gapS: 20, events: [[{ type: "speechStart" }], [{ type: "speechEnd" }, { type: "final", text: "Rivet, what were you saying" }]] });
    expect(record?.reason).toBe("fixed_line");
    const repeated = of(rig, "transcript").slice(before).filter((m) => (m as { role?: string }).role === "assistant").map((m) => (m as { text: string }).text).join(" ");
    for (const sentence of six) expect(repeated).toContain(sentence);
  });
});
