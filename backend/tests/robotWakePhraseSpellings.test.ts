// Owner, 2027-01-02: "Make those name variants work". Speech-to-text wrote the robot's name as Ricci, Rici, Reiki, Rishi, Ricky or a clipped
// "reach", and the greeting as "Hay", and Home then found no wake phrase in the line. Right after a greeting word the name is matched by a
// looser sound; a bare name keeps the strict match.
import { describe, expect, test } from "bun:test";
import { decideByRules, fromWakePhrase, hasWakePhrase, nameUse, nameVariants, type AddressedInput } from "@/lib/robotAddressed";

const names = ["Reachy Mini"];
const input = (text: string, extra: Partial<AddressedInput> = {}): AddressedInput => ({ text, names, nowMs: 100_000, lastSpokeAtMs: null, recent: [], ...extra } as AddressedInput);
const HEARD = ["Ricci", "Rici", "Reiki", "Rishi", "Ricky", "Rikki", "reach", "Rich", "Reachy", "Ritchie"];

describe("the wake phrase in the spellings speech-to-text writes", () => {
  test("a greeting then a near spelling of the name is the wake phrase", () => {
    for (const name of HEARD) for (const greeting of ["Hey", "Hay", "OK"]) expect(`${greeting} ${name}: ${hasWakePhrase(`${greeting} ${name}, turn off the dining room light`, names)}`).toBe(`${greeting} ${name}: true`);
  });
  test("it is answered from a loudspeaker's place with no face, like the name as written", () => {
    for (const name of HEARD) expect(decideByRules(input(`and now the weather hey ${name} turn off the dining room light`, { loudspeakerSuspected: true, noFaceAtVoice: true }))).toEqual({ verdict: "answer", reason: "name_address" });
  });
  test("the request starts at the wake phrase and the spelling counts as the name", () => {
    expect(fromWakePhrase("tonight on the news hay ricky turn off the light", names)).toBe("hay ricky turn off the light");
    expect(nameVariants(names, "Hey Ricci, what time is it")).toContain("ricci");
    expect(nameUse("Hey Reiki, what time is it", names)).toBe("address");
  });
  test("without a greeting the loose spellings are not the name, and other words after a greeting are not either", () => {
    for (const said of ["Ricky, get over here", "I saw Ricci yesterday", "what a reach that was", "Reiki is relaxing"]) expect(`${said}: ${nameVariants(names, said).length}`).toBe(`${said}: 1`);
    for (const said of ["hey rocky come here", "hi rachel", "ok really", "hey, turn off the light", "hey risky move", "hello richard"]) expect(`${said}: ${hasWakePhrase(said, names)}`).toBe(`${said}: false`);
  });
});
