import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const KIT_TOKENS = fileURLToPath(new URL("../../node_modules/@maipai/ui/src/tokens.css", import.meta.url));
const HOME_TOKENS = fileURLToPath(new URL("./tokens.css", import.meta.url));

describe("shared UI scale tokens (UI-SCALE-01)", () => {
  test("kit tokens match the approved scale", () => {
    const css = readFileSync(KIT_TOKENS, "utf8");
    for (const declaration of [
      "--radius-xs: 4px", "--radius-sm: 8px", "--radius-ctl: 12px", "--radius-pop: 16px",
      "--radius-dock: 20px", "--radius-console: 24px", "--ctl-s: 28px", "--ctl: 32px",
      "--ctl-l: 40px", "--ctl-touch: 44px", "--header-h: 56px", "--aside-control-w: 300px",
      "--pop-w: 320px", "--dialog-w: 440px", "--chip-fill: color-mix(in srgb, var(--foreground) 6%, transparent)",
      "--chip-hover: color-mix(in srgb, var(--foreground) 11%, transparent)",
      "--chip-press: color-mix(in srgb, var(--foreground) 16%, transparent)",
    ]) expect(css).toContain(declaration);
  });

  test("Home does not redefine kit-owned scale tokens", () => {
    const css = readFileSync(HOME_TOKENS, "utf8");
    for (const token of ["--radius-ctl", "--radius-dock", "--radius-console", "--ctl", "--ctl-l"]) {
      expect(css).not.toMatch(new RegExp(`(?:^|[;{\\s])${token}:`, "m"));
    }
  });
});
