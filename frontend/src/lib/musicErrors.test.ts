import { describe, expect, test } from "bun:test";
import { musicErrorLine, musicRecovery } from "./musicErrors";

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

describe("musicRecovery (R11c)", () => {
  test("a full disk and a missing model each get a button to the screen that fixes it; other codes get none", () => {
    expect(musicRecovery("storage_full")).toEqual({ label: "Open storage", to: "/settings/home/storage" });
    expect((musicRecovery("not_installed") as { to: string }).to).toBe("/settings/models");
    expect(musicRecovery("timeout")).toEqual({ label: "Make a shorter song", remake: "quick" });
    expect(musicRecovery("too_long")).toEqual({ label: "Make a shorter song", remake: "quick" });
    expect(musicRecovery("bad_file")).toBeNull();
    expect(musicRecovery(null)).toBeNull();
  });
});
