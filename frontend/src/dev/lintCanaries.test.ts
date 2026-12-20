import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { colorFindings } from "./colorLints";
import { errorFindings } from "./errorLints";
import { formatCallFindings, i18nFindings } from "./i18nLints";
import { classNameOverrideFindings, cssOverrideFindings, wrapperFindings } from "./kitElementLints";
import { handBuiltChatComponents } from "./handBuiltChat";
import { typeFindings } from "./typeLints";

const SRC = fileURLToPath(new URL("..", import.meta.url));

const canaries = {
  colorLints: () => [
    colorFindings(SRC, { "fixture.tsx": `const x = "bg-blue-500";` }).length > 0,
    colorFindings(SRC, { "fixture.tsx": `const x = "bg-primary text-foreground";` }).length === 0,
  ],
  errorLints: () => [
    errorFindings(SRC, { "fixture.tsx": `toast.error(error.message);` }).length > 0,
    errorFindings(SRC, { "fixture.tsx": `toast.success("Saved");` }).length === 0,
  ],
  i18nLints: () => [
    i18nFindings(SRC, { "fixture.tsx": `<button>Save</button>` }).length > 0,
    i18nFindings(SRC, { "fixture.tsx": `<Trans id="Save" message="Save" />` }).length === 0,
  ],
  formatCallFindings: () => [
    formatCallFindings(SRC, { "fixture.ts": `new Intl.DateTimeFormat().format(new Date());` }).length > 0,
    formatCallFindings(SRC, { "lib/format.ts": `new Intl.DateTimeFormat().format(new Date());` }).length === 0,
  ],
  typeLints: () => [
    typeFindings(SRC, { "fixture.tsx": `import { X } from "lucide-react"; const x = "rounded-[13px]";` }).length > 0,
    typeFindings(SRC, { "fixture.tsx": `const x = "rounded-full rounded-[var(--radius-card)]";` }).length === 0,
  ],
  classNameOverrideFindings: () => [
    classNameOverrideFindings(SRC, { "fixture.tsx": `import { Button } from "@maipai/ui/src/ui/button"; export const X = () => <Button className="p-4" />;` }).length > 0,
    classNameOverrideFindings(SRC, { "fixture.tsx": `import { Button } from "@maipai/ui/src/ui/button"; export const X = () => <Button className="text-sm" />;` }).length === 0,
  ],
  wrapperFindings: () => [
    wrapperFindings(SRC, { "shell/pages/SeededPanel.tsx": `import { CanvasSplit } from "@maipai/ui/src/elements/canvas-split"; export function Pane() { return <CanvasSplit />; }` }).length > 0,
    wrapperFindings(SRC, { "apps/chat/Ordinary.tsx": `export function Ordinary() { return <div />; }`, "apps/chat/elementBindings.ts": `` }).length === 0,
  ],
  cssOverrideFindings: () => [
    cssOverrideFindings(SRC, { "shell/fixture.css": `[data-slot="aui_composer-shell"] { padding: 8px; }` }, new Set()).length > 0,
    cssOverrideFindings(SRC, { "shell/fixture.css": `[data-slot="aui_composer-shell"] { --composer-gap: 8px; }` }, new Set()).length === 0,
  ],
  handBuiltChat: () => [
    Object.keys(handBuiltChatComponents(SRC, { "apps/chat/fixture.tsx": `export function Drawn() { return <div />; }` })).length > 0,
    Object.keys(handBuiltChatComponents(SRC, { "apps/chat/fixture.tsx": `export function Composed() { return <Thread />; }` })).length === 0,
  ],
} satisfies Record<string, () => [boolean, boolean]>;

describe("lint canaries", () => {
  for (const [name, run] of Object.entries(canaries)) {
    test(`${name} catches and passes`, () => {
      const [caught, passed] = run();
      expect(caught, `${name} must flag its fixture`).toBe(true);
      expect(passed, `${name} must accept its fixture`).toBe(true);
    });
  }

  test("every lint implementation has canaries", () => {
    const implementations = readdirSync(SRC).filter((name) => /Lints\.ts$/.test(name)).map((name) => name.replace(/\.ts$/, ""));
    implementations.push("handBuiltChat");
    const missing = implementations.filter((name) => !(name in canaries));
    expect(missing.map((name) => `no canaries for ${name}`)).toEqual([]);
  });
});
