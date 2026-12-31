// One set of permission mode names on the phone and the desktop: the desktop's own words (codeWords.modeName).
import { describe, expect, test } from "bun:test";
import { permissionDefs, permissionWords } from "@/shell/composer/composerPick";
import { modeName } from "@/apps/code/codeWords";

describe("permission mode names", () => {
  test("the phone's chooser and the picker use the desktop's words", () => {
    for (const def of permissionDefs("careful")) expect(def.label).toBe(modeName(def.id));
    expect(permissionWords("plan")).toBe("Plan");
    expect(permissionWords("auto_edit")).toBe("Auto-accept edits");
  });
});
