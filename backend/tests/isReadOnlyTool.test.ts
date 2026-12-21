import { expect, test } from "bun:test";
import { isReadOnlyTool } from "@/lib/isReadOnlyTool";

test("only a declared, non-consequential package with no write permission counts as reading", () => {
  expect(isReadOnlyTool({ read_only: true, consequential: false, permissions: [] })).toBe(true);
  expect(isReadOnlyTool({ read_only: true, consequential: false, permissions: ["network"] })).toBe(true);
  expect(isReadOnlyTool({ consequential: false, permissions: [] })).toBe(false);
  expect(isReadOnlyTool({ read_only: false, consequential: false, permissions: [] })).toBe(false);
  expect(isReadOnlyTool({ read_only: true, consequential: true, permissions: [] })).toBe(false);
  expect(isReadOnlyTool({ read_only: true, consequential: false, permissions: ["memory:write"] })).toBe(false);
  expect(isReadOnlyTool({ read_only: true, consequential: false, permissions: ["home:control:write"] })).toBe(false);
  expect(isReadOnlyTool(undefined)).toBe(false);
});
