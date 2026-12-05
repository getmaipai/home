import { describe, expect, test } from "bun:test";
import { musicErrorLine } from "./musicErrors";

describe("musicErrorLine (R11b)", () => {
  test("a known code gets its own plain sentence, not the Hub's line", () => {
    expect(musicErrorLine("storage_full", "server words")).toContain("Your storage is full");
    expect(musicErrorLine("timeout", null)).toContain("took longer than expected");
    expect(musicErrorLine("stems_unavailable", "x")).toBe("The stems could not be made. Try again in a minute.");
  });
  test("an unknown code falls back to the Hub's line; no line gives undefined", () => {
    expect(musicErrorLine("brand_new_code", "Server sentence.")).toBe("Server sentence.");
    expect(musicErrorLine(null, "Server sentence.")).toBe("Server sentence.");
    expect(musicErrorLine("brand_new_code", null)).toBeUndefined();
  });
});
