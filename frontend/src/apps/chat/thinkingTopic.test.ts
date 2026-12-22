import { describe, expect, test } from "bun:test";
import { pickThinkingIcon, type ThinkingIcon } from "./thinkingTopic";

describe("pickThinkingIcon", () => {
  test("an active tool decides the icon before any keywords", () => {
    expect(pickThinkingIcon({ tool: "web_search", turns: ["my card was declined"] })).toBe("search");
    expect(pickThinkingIcon({ tool: "weather", turns: [] })).toBe("weather");
    expect(pickThinkingIcon({ tool: "calendar_create", turns: [] })).toBe("calendar");
    expect(pickThinkingIcon({ tool: "mail_send", turns: [] })).toBe("mail");
  });
  test("without a tool the last message wins over older turns", () => {
    expect(pickThinkingIcon({ turns: ["what is the weather tomorrow", "my Apple Pay card shows a warning"] })).toBe("payment");
    expect(pickThinkingIcon({ turns: ["my Apple Pay card shows a warning", "what is the weather tomorrow"] })).toBe("weather");
  });
  test("older turns count when the last message has no topic, at most the last three", () => {
    expect(pickThinkingIcon({ turns: ["book a flight to Rome", "ok", "yes"] })).toBe("travel");
    expect(pickThinkingIcon({ turns: ["book a flight to Rome", "ok", "yes", "thanks"] })).toBeNull();
  });
  test("a plain turn gets no icon", () => {
    expect(pickThinkingIcon({ turns: ["hello there"] })).toBeNull();
    expect(pickThinkingIcon({ turns: [] })).toBeNull();
  });
  test("keywords cover the closed set", () => {
    const cases: Array<[string, ThinkingIcon]> = [
      ["play some jazz music", "music"], ["show my photos from the trip", "photo"], ["make a video", "video"],
      ["summarize this document", "document"], ["buy new shoes", "shopping"], ["my budget and savings", "money"],
      ["write a python function", "code"], ["turn off the living room lights", "device"], ["my doctor appointment and medicine", "health"],
      ["directions to the nearest pharmacy", "place"], ["schedule a meeting on friday", "calendar"],
    ];
    for (const [text, icon] of cases) expect(pickThinkingIcon({ turns: [text] })).toBe(icon);
  });
  test("a safety-flagged turn, or a child or teen asking about health or people, gets dots only", () => {
    expect(pickThinkingIcon({ turns: ["my card"], safetyFlagged: true })).toBeNull();
    expect(pickThinkingIcon({ turns: ["my doctor"], band: "child" })).toBeNull();
    expect(pickThinkingIcon({ turns: ["my doctor"], band: "teen" })).toBeNull();
    expect(pickThinkingIcon({ turns: ["my doctor"], band: "adult" })).toBe("health");
    expect(pickThinkingIcon({ turns: ["play music"], band: "child" })).toBe("music");
  });
  test("a private or hidden chat shown to someone else gets dots only", () => {
    expect(pickThinkingIcon({ turns: ["my card"], viewerIsOwner: false })).toBeNull();
  });
});
