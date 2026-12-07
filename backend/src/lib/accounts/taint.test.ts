import { describe, expect, test } from "bun:test";
import { brakeFor } from "@/lib/toolBrake";
import { runTaint } from "./taint";

describe("runTaint", () => {
  test("an empty context sets neither bit", () => {
    expect(runTaint([])).toEqual({ untrusted: false, private: false });
  });

  test("search_result and page set untrusted only", () => {
    expect(runTaint([{ source: "search_result" }])).toEqual({ untrusted: true, private: false });
    expect(runTaint([{ source: "page" }])).toEqual({ untrusted: true, private: false });
  });

  test("an account item sets both bits", () => {
    expect(runTaint([{ source: "account" }])).toEqual({ untrusted: true, private: true });
  });

  test("a mixed context takes the strongest bits", () => {
    expect(runTaint([{ source: "page" }, { source: "account" }, { source: "window" }])).toEqual({ untrusted: true, private: true });
  });

  test("unrelated sources set neither bit", () => {
    expect(runTaint([{ source: "window" }, { source: "memory" }, { source: "utterance" }])).toEqual({ untrusted: false, private: false });
  });
});

describe("brakeFor with account taint", () => {
  const adult = { id: "p1", role: "owner", band: "adult" as const };

  test("an account-tainted lists delete asks even in mode do", () => {
    const result = brakeFor({ tool: "lists", action: "delete", args: {}, itemCount: 1, actor: adult, tainted: runTaint([{ source: "account" }]).untrusted, mode: "do" });
    expect(result.decision).toBe("ask");
  });

  test("an account-tainted remind write asks even in mode do", () => {
    const result = brakeFor({ tool: "remind", action: "add", args: {}, itemCount: 1, actor: adult, tainted: runTaint([{ source: "account" }]).untrusted, mode: "do" });
    expect(result.decision).toBe("ask");
  });

  test("a window-only context lets a small non-destructive write run in mode do", () => {
    const result = brakeFor({ tool: "lists", action: "add", args: {}, itemCount: 1, actor: adult, tainted: runTaint([{ source: "window" }]).untrusted, mode: "do" });
    expect(result.decision).toBe("do");
  });
});
