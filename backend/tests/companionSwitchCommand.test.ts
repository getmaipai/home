import { expect, test } from "bun:test";
import { parseCompanionSwitch } from "@/lib/companionSwitchCommand";

test("whole-utterance switch requests match", () => {
  for (const [text, name] of [["talk to Nova", "Nova"], ["Talk to nova.", "nova"], ["switch to Marlow, please", "Marlow"], ["let me talk to Sage", "Sage"], ["can I talk to Iris?", "Iris"], ["put Willow on", "Willow"], ["get me Atlas", "Atlas"]] as const) {
    expect(parseCompanionSwitch(text)).toEqual({ name });
  }
});

test("other sentences do not match", () => {
  for (const text of ["I talked to Nova yesterday about dinner", "talk to Nova about my taxes and then book a table", "switch to dark mode and then tell me a joke", "", "talk to", "what should I say when I talk to my boss"]) {
    expect(parseCompanionSwitch(text)).toBeNull();
  }
});
