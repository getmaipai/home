import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { kitModulesNeedingTheAlias } from "./kitAliasModules";

describe("kitModulesNeedingTheAlias", () => {
  test("lists a kit module that reaches the alias only through a relative import", () => {
    const root = mkdtempSync(join(tmpdir(), "kit-alias-"));
    mkdirSync(join(root, "kit/elements"), { recursive: true });
    mkdirSync(join(root, "home"));
    writeFileSync(join(root, "kit/elements/words.tsx"), 'import { i18n } from "@/kit/i18n";\n');
    writeFileSync(join(root, "kit/elements/follow.ts"), 'import { words } from "./words";\n');
    writeFileSync(join(root, "kit/elements/plain.ts"), "export const one = 1;\n");
    writeFileSync(join(root, "home/a.tsx"), 'import a from "@maipai/ui/src/elements/follow";\nimport b from "@maipai/ui/src/elements/plain";\n');
    expect(kitModulesNeedingTheAlias(join(root, "kit"), join(root, "home"))).toEqual(["@maipai/ui/src/elements/follow"]);
    rmSync(root, { recursive: true, force: true });
  });
});
