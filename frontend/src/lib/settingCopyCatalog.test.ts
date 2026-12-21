import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SETTING_COPY } from "./settingCopy.generated";

// The en-US catalog overrides the source text on screen, so a stale entry shows people old words.
test("the turn trace help on screen says that adults' words are kept", () => {
  const key = "setting.diagnostics.turn_trace.help";
  const po = readFileSync(join(import.meta.dir, "../locales/en-US/messages.po"), "utf8");
  const shown = po.split(`msgid "${key}"\nmsgstr `)[1]?.split("\n")[0];
  expect(JSON.parse(shown ?? "null")).toBe((SETTING_COPY as Record<string, { en: string }>)[key]!.en);
});
