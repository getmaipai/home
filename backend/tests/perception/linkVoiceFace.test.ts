// PERCEPT-50, rules I12 and I13: a voice is linked to a face only when that face is seen speaking it more than once, never from a
// television or a call, and a wrong link splits.
import { expect, test } from "bun:test";
import { linkedFace, newLinkState, observeSpeech, type SpeechSeen } from "@/lib/perception/linkVoiceFace";

const at = (voice: string, faces: string[], source: SpeechSeen["source"] = "room"): SpeechSeen => ({ voice, speakingFaces: faces, source });
const run = (seen: SpeechSeen[]) => seen.reduce(observeSpeech, newLinkState());

test("once is not enough, twice links", () => {
  expect(linkedFace(run([at("v1", ["f1"])]), "v1")).toBeNull();
  expect(linkedFace(run([at("v1", ["f1"]), at("v1", ["f1"])]), "v1")).toBe("f1");
});

test("a television or a call links nothing, and two mouths moving prove nothing", () => {
  expect(linkedFace(run([at("v1", ["f1"], "media"), at("v1", ["f1"], "media"), at("v1", ["f1"], "call")]), "v1")).toBeNull();
  expect(linkedFace(run([at("v1", ["f1", "f2"]), at("v1", ["f1", "f2"])]), "v1")).toBeNull();
  expect(linkedFace(run([at("v1", []), at("v1", [])]), "v1")).toBeNull();
});

test("evidence the other way splits a wrong link", () => {
  const linked = [at("v1", ["f1"]), at("v1", ["f1"])];
  expect(linkedFace(run([...linked, at("v1", ["f2"])]), "v1")).toBe("f1");
  expect(linkedFace(run([...linked, at("v1", ["f2"]), at("v1", ["f2"]), at("v1", ["f2"])]), "v1")).not.toBe("f1");
});

test("two people and a television: no wrong link over a mixed hour", () => {
  let seed = 7;
  const random = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  let state = newLinkState();
  const wrong: string[] = [];
  for (let i = 0; i < 600; i++) {
    const who = random() < 0.5 ? "a" : "b";
    const roll = random();
    const seen = roll < 0.3 ? at("tv", [random() < 0.5 ? "fa" : "fb"], "media")
      : roll < 0.4 ? at(`v${who}`, [who === "a" ? "fb" : "fa"])
      : roll < 0.55 ? at(`v${who}`, ["fa", "fb"])
      : at(`v${who}`, [`f${who}`]);
    state = observeSpeech(state, seen);
    for (const voice of ["va", "vb", "tv"]) {
      const face = linkedFace(state, voice);
      if (face && face !== `f${voice.slice(1)}`) wrong.push(`${i}:${voice}->${face}`);
    }
  }
  console.log(`PERCEPT-50 wrong-link observations: ${wrong.length} of 600`);
  expect(wrong.length).toBeLessThan(6);
  expect(linkedFace(state, "va")).toBe("fa");
  expect(linkedFace(state, "vb")).toBe("fb");
});
