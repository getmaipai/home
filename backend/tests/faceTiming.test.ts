import { beforeEach, expect, spyOn, test } from "bun:test";
import { __resetFaceTimingForTests, summarizeFaceMs, timeFacePass } from "@/lib/faceTiming";

beforeEach(() => __resetFaceTimingForTests());

test("count, mean and p95 are plain numbers", () => {
  expect(summarizeFaceMs([10, 20, 30, 40, 100])).toEqual({ count: 5, meanMs: 40, p95Ms: 100 });
});

test("twenty passes log one line with numbers only, and a failing pass is still counted", async () => {
  const lines: string[] = [];
  const spy = spyOn(console, "info").mockImplementation((line: string) => { lines.push(String(line)); });
  for (let i = 0; i < 19; i++) await timeFacePass(async () => "x");
  await timeFacePass(async () => { throw new Error("boom"); }).catch(() => undefined);
  spy.mockRestore();
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatch(/^\[face-pass\] count=20 mean_ms=\d+ p95_ms=\d+$/);
});
