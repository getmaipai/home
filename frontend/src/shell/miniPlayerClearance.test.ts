import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("./tokens.css", import.meta.url), "utf8");

test("mini player and minimize control clear the phone navigation through the kit's --phone-nav-offset", () => {
  const phoneBlock = css.match(/@media\s*\(max-width:\s*639\.98px\)\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  const miniRule = phoneBlock.match(/html:has\(\[data-slot="phone-nav"\]\) \[data-slot="global-mini-player"\]\s*\{([^}]*)\}/)?.[1] ?? "";
  expect(miniRule).toContain("bottom: var(--phone-nav-offset);");
  expect(miniRule).not.toContain("49px");
  expect(phoneBlock).toContain('html:has([data-slot="phone-nav"]):has([data-slot="global-mini-player"]) [data-slot="rail-body"]');
});
