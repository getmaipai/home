import { describe, expect, test } from "bun:test";
import { testCommandFor, summarizeTestOutput } from "@/lib/codingTestStamp";

describe("testCommandFor", () => {
  test("a package.json test script gives the run-script argv", () => {
    expect(testCommandFor({ "package.json": JSON.stringify({ scripts: { test: "bun test" } }) })).toEqual(["bun", "run", "test"]);
  });
  test("no test script, no package.json, or unreadable json gives null", () => {
    expect(testCommandFor({ "package.json": JSON.stringify({ scripts: { build: "tsc" } }) })).toBeNull();
    expect(testCommandFor({})).toBeNull();
    expect(testCommandFor({ "package.json": "{not json" })).toBeNull();
  });
  test("npm's placeholder test script is not a real test", () => {
    expect(testCommandFor({ "package.json": JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }) })).toBeNull();
  });
});

describe("summarizeTestOutput", () => {
  test("picks the last line that carries pass or fail counts", () => {
    expect(summarizeTestOutput("bun test v1\n 1 pass\n 0 fail\nRan 1 test\n")).toBe("0 fail");
    expect(summarizeTestOutput("a\n 3 passed, 1 failed\nDone in 2s\n")).toBe("3 passed, 1 failed");
  });
  test("with no counts it is the last non-empty line, cut to 200 characters", () => {
    expect(summarizeTestOutput("boom\n\n")).toBe("boom");
    expect(summarizeTestOutput("x".repeat(500)).length).toBe(200);
    expect(summarizeTestOutput("")).toBe("");
  });
});
