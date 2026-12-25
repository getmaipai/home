import { beforeEach, expect, spyOn, test } from "bun:test";
import { __resetFaceTimingForTests, noteFacePassMs, summarizeFaceMs } from "@/lib/faceTiming";

beforeEach(() => __resetFaceTimingForTests());

test("count, mean and p95 are plain numbers", () => {
  expect(summarizeFaceMs([10, 20, 30, 40, 100])).toEqual({ count: 5, meanMs: 40, p95Ms: 100 });
});

test("twenty passes log one line with numbers only", () => {
  const lines: string[] = [];
  const spy = spyOn(console, "info").mockImplementation((line: string) => { lines.push(String(line)); });
  for (let i = 0; i < 20; i++) noteFacePassMs(10 + i);
  noteFacePassMs(Number.NaN);
  noteFacePassMs(-5);
  spy.mockRestore();
  expect(lines).toEqual(["[face-pass] count=20 mean_ms=20 p95_ms=28"]);
});

test("the module imports nothing and takes only a number (VISION-02c: no picture, print, name or person reaches it)", async () => {
  const source = await Bun.file(new URL("../src/lib/faceTiming.ts", import.meta.url)).text();
  expect(source).not.toMatch(/^import /m);
  expect(source).not.toMatch(/fetch|writeFile|appendFile|Database|db\./);
});
