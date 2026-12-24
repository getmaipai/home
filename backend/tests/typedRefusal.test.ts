import { expect, test } from "bun:test";
import { isTypedRefusal } from "@/lib/turnMachine/turnNext";

test("a short whole-message refusal declines", () => {
  for (const text of ["no", "No", "nope.", "nah!", "no thanks", "No, thanks.", "no thank you", "nope thanks", "no don't", "no stop", "  NO  "]) {
    expect(isTypedRefusal(text)).toBe(true);
  }
});

test("anything longer or not a refusal goes to the model", () => {
  for (const text of ["no problem, go ahead", "No, please do it", "no worries", "nobody", "not now", "no thanks, do it anyway", "yes", ""]) {
    expect(isTypedRefusal(text)).toBe(false);
  }
});
