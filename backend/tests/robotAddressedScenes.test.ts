// Talk timing: the harder scored scenes. With a recorded judge every scene line gets its expected step (zero false replies, zero
// misses); the documented known misses keep the wrong step they have today, so a fix is noticed and the line moves to SCENES.
import { describe, expect, test } from "bun:test";
import { decideAddressed, type AddressedJudge } from "@/lib/robotAddressed";
import { KNOWN_MISSES, KNOWN_MISS_SCENES, SCENES } from "./fixtures/robotAddressedScenes";
import { falseReplies, misses, runScript, show } from "./fixtures/robotAddressedScript";

const readings = (scenes: typeof SCENES): AddressedJudge => {
  const byText = new Map(scenes.flatMap((s) => s.lines).filter((l) => l.judge).map((l) => [l.text, l.judge!]));
  return async (ctx) => byText.get(ctx.text) ?? null;
};

describe("talk timing: harder scored scenes", () => {
  test("every scene line gets its expected step with a competent judge", async () => {
    const rows = await runScript(readings(SCENES), SCENES);
    const off = rows.filter((r) => r.got.verdict !== r.line.expect);
    if (off.length) console.info(`wrong step:\n${off.map((r) => `  [${r.scene}] "${r.line.text}" expected ${r.line.expect}, got ${r.got.verdict} (${r.got.reason})`).join("\n")}`);
    expect(falseReplies(rows).map((r) => r.line.text)).toEqual([]);
    expect(misses(rows).map((r) => r.line.text)).toEqual([]);
    expect(off.map((r) => r.line.text)).toEqual([]);
  });

  test("the scenes cover the seven cases and every step", () => {
    const names = SCENES.map((s) => s.name).join("|");
    for (const word of ["Call on speaker", "TV drama", "talk about the robot", "guest", "monologue", "asked a question", "closed"]) expect(names).toContain(word);
    const steps = new Set(SCENES.flatMap((s) => s.lines).map((l) => l.expect));
    for (const step of ["ignore", "notice", "offer", "answer"]) expect(steps.has(step as never)).toBe(true);
  });

  test("the known misses are still wrong in the way the notes say", async () => {
    const rows = await runScript(readings(KNOWN_MISS_SCENES), KNOWN_MISS_SCENES);
    for (const miss of KNOWN_MISSES) {
      const row = rows.find((r) => r.scene === miss.scene && r.line.text === miss.text);
      expect(row, `${miss.scene}: ${miss.text}`).toBeDefined();
      expect(row!.got.verdict).toBe(miss.gets);
      expect(row!.got.verdict).not.toBe(row!.line.expect);
    }
    console.info(`[addressed-scenes] known misses=${KNOWN_MISSES.length}\n${show(rows.filter((r) => KNOWN_MISSES.some((m) => m.text === r.line.text)))}`);
  });
});

describe("a judge that reads broadcast and also name-to is not an answer (found by the real judge bench, 2026-12-15)", () => {
  const contradictory: AddressedJudge = async () => ({ style: "broadcast", could_be_for_me: "unsure", name_use: "to", continues_exchange: "unsure" });
  const base = { names: ["Reachy"], nowMs: 0, recent: [], lastSpokeAtMs: null, followUpMs: 8000 };
  test("with no face at the voice it is an offer, not an answer", async () => {
    const got = await decideAddressed({ ...base, text: "Reachy has been so slow today." }, contradictory);
    expect(got.verdict).toBe("offer");
  });
  test("with a face at the voice the name still wins", async () => {
    const got = await decideAddressed({ ...base, text: "Reachy has been so slow today.", faceAtVoice: true, looked: true }, contradictory);
    expect(got.verdict).toBe("answer");
  });
});
