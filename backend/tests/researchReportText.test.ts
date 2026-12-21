import { expect, test } from "bun:test";
import { researchReportText } from "@/lib/researchReportText";

test("a finished task reads as a short report with its sources", () => {
  const text = researchReportText({ goal: "  Insulating a small attic ", answer: "Seal air leaks first.", sources: [{ title: "Guide", url: "https://example.com/a" }, { title: "", url: "https://example.com/b" }, { title: "Again", url: "https://example.com/a" }, { title: "Bad", url: "javascript:alert(1)" }] });
  expect(text).toBe("# Insulating a small attic\n\nSeal air leaks first.\n\n## Sources\n\n- [Guide](https://example.com/a)\n- [https://example.com/b](https://example.com/b)");
  expect(researchReportText({ goal: "x", answer: "y", sources: [] })).toBe("# x\n\ny");
  expect(researchReportText({ goal: "x", answer: "  ", sources: [] })).toBeNull();
  expect(researchReportText({ goal: "a [b] c", answer: "y", sources: [{ title: "t]u", url: "https://example.com/(z)" }] })).toContain("- [t\\]u](https://example.com/%28z%29)");
});
