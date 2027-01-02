import { expect, test } from "bun:test";
import { sizeText } from "@/lib/media/sizeText";

test("a tiny file reads in KB, never 0.0 MB", () => {
  expect(sizeText(1)).toBe("1 KB");
  expect(sizeText(20 * 1024)).toBe("20 KB");
});

test("larger files read in MB with one decimal", () => {
  expect(sizeText(200 * 1024)).toBe("0.2 MB");
  expect(sizeText(5 * 1024 * 1024)).toBe("5.0 MB");
});
