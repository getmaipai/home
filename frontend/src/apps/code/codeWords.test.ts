// W2-B: the Code app's plain words for the companion speaker and the composer modes.
import { describe, expect, test } from "bun:test";
import { messageWords, modeName, waitingWords } from "./codeWords";

describe("the speaker words", () => {
  test("each string carries the name", () => {
    expect(messageWords("Nova")).toBe("Message Nova. Type @ to point at a file.");
    // The status line under a question the agent asked the person: it waits for the person, never "for" the companion.
    expect(waitingWords()).toBe("Waiting for you");
  });
});

describe("the mode names", () => {
  test("the three modes read in plain words", () => {
    expect(modeName("ask")).toBe("Asks first");
    expect(modeName("auto_edit")).toBe("Edits by itself");
    expect(modeName("plan")).toBe("Plans only");
  });
});