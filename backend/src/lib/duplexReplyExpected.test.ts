// REPLY-EXPECTED-01: a spoken question opens the microphone. Driven through the real duplex session, the real deps and the real
// addressed gate (the spoken-line rig), with the small judge model unavailable, so only the rule can let the answer through.
import { describe, expect, test } from "bun:test";
import { makeRig } from "@/lib/duplexSpokenRig";
import { __resetFloorsForTests } from "@/lib/robotFloor";
import { REPLY_WINDOW_S } from "@/lib/robotReplyExpected";

const LONG_ANSWER = "well I think the blue one with the stripes would look much nicer on that shelf honestly";
const listens = (sent: unknown[]) => sent.filter((m) => (m as { type?: string }).type === "listen");

describe("the robot asks a question", () => {
  test("it is told to keep listening, and a long answer with no name is answered", async () => {
    const rig = makeRig({ reply: "I like both of them. Which one do you want on the shelf?" });
    expect((await rig.say("Rivet, which vase should we keep?"))?.outcome).toBe("answered");
    expect(listens(rig.sent)).toEqual([{ type: "listen", reason: "reply_expected", seconds: REPLY_WINDOW_S }] as never);
    const answer = await rig.say(LONG_ANSWER);
    expect(answer?.outcome).toBe("answered");
    rig.close();
  }, 60_000);

  test("a reply that asks nothing sends no listen message, and the same long line is not taken as an answer", async () => {
    const rig = makeRig({ reply: "I like both of them. The blue one is my favorite." });
    expect((await rig.say("Rivet, which vase should we keep?"))?.outcome).toBe("answered");
    expect(listens(rig.sent)).toEqual([]);
    __resetFloorsForTests(); // the floor has closed: only a question the robot asked would keep the microphone for a long line
    expect((await rig.say(LONG_ANSWER))?.outcome).toBe("dropped-not-addressed");
    rig.close();
  }, 60_000);

  test("a dismissal after the question is still a dismissal", async () => {
    const rig = makeRig({ reply: "Do you want me to go on?" });
    await rig.say("Rivet, tell me about the moon");
    expect((await rig.say("never mind"))?.outcome).not.toBe("answered");
    rig.close();
  }, 60_000);
});
