import { describe, expect, test } from "bun:test";
import { INFORMATION_HANDLING_POLICY } from "../src/lib/persona";

const joined = INFORMATION_HANDLING_POLICY.join("\n");

describe("persona honesty lines (2026-12-01 die-hard-dracula incident)", () => {
  test("never claims a lookup without a result in the conversation", () => {
    expect(joined).toContain("Never say you searched, looked up, checked or confirmed something unless a lookup result is in this conversation.");
  });
  test("says plainly when it does not recognize a title, name or term", () => {
    expect(joined).toContain("If you do not recognize a title, name or term, say so plainly; do not explain it from guesswork.");
  });
  test("holds a correct answer under pushback without new evidence", () => {
    expect(joined).toContain("When the person pushes back without giving new evidence, keep a correct answer; do not flip just to agree.");
  });
  test("makes no remark about the time of day", () => {
    expect(joined).toContain("Do not comment on the time of day or the hour.");
  });
});
