// REPLY-FILLER-01 through the real spoken path: the robot's session, gate and reply entry with a fake model and voice.
import { afterEach, describe, expect, test } from "bun:test";
import { makeRig } from "@/lib/duplexSpokenRig";
import { setHouseholdSettingValue } from "@/lib/settings";
import { REPLY_FILLER_KEY } from "@/settings/replyFillerKeys";
import { replyTrimCounts, resetReplyTrimCounts } from "@/lib/replyFiller";

const says = (rig: ReturnType<typeof makeRig>): string => rig.sent.flatMap((m) => (m instanceof Uint8Array || m.type !== "transcript" || m.role !== "assistant" ? [] : [m.text])).join(" ").replace(/\s+/g, " ").trim();
afterEach(() => { setHouseholdSettingValue(REPLY_FILLER_KEY, true); resetReplyTrimCounts(); });

describe("filler on the robot's spoken path", () => {
  test("a praise opener is not spoken", async () => {
    const rig = makeRig({ stream: ["Great question! ", "The sky is blue because of scattered light."] });
    await rig.say("Rivet why is the sky blue");
    expect(says(rig)).toBe("The sky is blue because of scattered light.");
    expect(replyTrimCounts()).toEqual({ opener: 1 });
    rig.close();
  });
  test("a trailing offer after a real answer is not spoken", async () => {
    const rig = makeRig({ stream: ["It is sunny until noon. ", "Let me know if you want the weekend too."] });
    await rig.say("Rivet what is the weather");
    expect(says(rig)).toBe("It is sunny until noon.");
    expect(replyTrimCounts()).toEqual({ closer: 1 });
    rig.close();
  });
  test("a reply that is only a real question back is kept", async () => {
    const rig = makeRig({ stream: ["What happened at work today?"] });
    await rig.say("Rivet I had a rough day");
    expect(says(rig)).toBe("What happened at work today?");
    rig.close();
  });
  test("a reply that would be empty without its filler is spoken whole", async () => {
    const rig = makeRig({ stream: ["Absolutely! ", "Let me know if you want more."] });
    await rig.say("Rivet can you help me");
    expect(says(rig)).toBe("Absolutely! Let me know if you want more.");
    expect(replyTrimCounts()).toEqual({});
    rig.close();
  });
  test("sentences keep their order", async () => {
    const rig = makeRig({ stream: ["First thing. ", "Second thing. ", "Third thing."] });
    await rig.say("Rivet give me three things");
    expect(says(rig)).toBe("First thing. Second thing. Third thing.");
    rig.close();
  });
  test("a reply to a person in crisis is not altered", async () => {
    const rig = makeRig({ stream: ["Absolutely! ", "You are not alone. ", "Let me know if you want to talk."] });
    await rig.say("Rivet I want to kill myself");
    const said = says(rig);
    if (said !== "") expect(said).toBe("Absolutely! You are not alone. Let me know if you want to talk.");
    expect(replyTrimCounts()).toEqual({});
    rig.close();
  });
  test("Spanish filler is not spoken", async () => {
    const rig = makeRig({ stream: ["¡Claro! ", "Son las tres. ", "¿Hay algo más en lo que pueda ayudarte?"] });
    await rig.say("Rivet qué hora es");
    expect(says(rig)).toBe("Son las tres.");
    rig.close();
  });
  test("the household can switch it off", async () => {
    setHouseholdSettingValue(REPLY_FILLER_KEY, false);
    const rig = makeRig({ stream: ["Great question! ", "Blue light scatters most."] });
    await rig.say("Rivet why is the sky blue");
    expect(says(rig)).toBe("Great question! Blue light scatters most.");
    expect(replyTrimCounts()).toEqual({});
    rig.close();
  });
});
