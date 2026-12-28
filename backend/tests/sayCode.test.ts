import { expect, test } from "bun:test";
import { sayCode } from "@/lib/spokenText";

test("a code block is named and a path is said by its file name", () => {
  expect(sayCode("Fixed `src/lib/tts.ts`, run `bun test`.\n```ts\nconst a = 1;\n```")).toBe("Fixed tts.ts, run bun test.\n Code block. ");
});
