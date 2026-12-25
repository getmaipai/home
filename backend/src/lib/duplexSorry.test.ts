// SORRY: when the robot chose to answer and nothing came out, it says a short "sorry" line, once. A line it set aside gets no such line.
import { describe, expect, test } from "bun:test";
import { makeRig } from "@/lib/duplexSpokenRig";

const says = (rig: ReturnType<typeof makeRig>): string[] => rig.sent.flatMap((m) => (m instanceof Uint8Array || m.type !== "transcript" || m.role !== "assistant" ? [] : [m.text]));

describe("a turn that was meant to be answered and was not", () => {
  test("the model fails: the robot says sorry", async () => {
    const rig = makeRig({ reply: () => Promise.reject(new Error("model down")) });
    await rig.say("Rivet can you tell me a joke");
    expect(rig.records.map((r) => `${r.outcome}:${r.reason}`)).toEqual(["error:reply_failed", "answered:sorry"]);
    expect(says(rig)).toEqual(["Sorry, I did not catch that."]);
    rig.close();
  });

  test("the model answers with no words at all (what time, a joke on the bench): the robot says sorry", async () => {
    const rig = makeRig({ stream: [] });
    await rig.say("Rivet can you tell me a joke");
    expect(rig.records.map((r) => `${r.outcome}:${r.reason}`)).toEqual(["error:empty_reply", "answered:sorry"]);
    expect(says(rig)).toEqual(["Sorry, I did not catch that."]);
    rig.close();
  });

  test("an immediate reply with empty text is not answered: the robot says sorry", async () => {
    const rig = makeRig({ reply: "" });
    await rig.say("Rivet can you tell me a joke");
    expect(rig.records.map((r) => `${r.outcome}:${r.reason}`)).toEqual(["error:empty_reply", "answered:sorry"]);
    expect(says(rig)).toEqual(["Sorry, I did not catch that."]);
    rig.close();
  });

  test("the voice returns nothing: one try, then no loop", async () => {
    const rig = makeRig({ synth: () => ({ async *[Symbol.asyncIterator]() { /* no audio */ } }) });
    await rig.say("Rivet can you tell me a joke");
    expect(rig.records.map((r) => r.reason)).toEqual(["voice_no_audio", "voice_no_audio"]);
    rig.close();
  });

  test("a line the robot set aside gets no sorry", async () => {
    const rig = makeRig({ reply: () => Promise.reject(new Error("model down")) });
    await rig.say("pass the salt please");
    expect(rig.records.map((r) => r.outcome)).toEqual(["dropped-not-addressed"]);
    expect(says(rig)).toEqual([]);
    rig.close();
  });
});
