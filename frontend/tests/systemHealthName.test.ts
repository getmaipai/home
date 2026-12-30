// PREP-28: the household's health page is called "System health" everywhere it is named; the address stays /status.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import areas from "@maipai/spec/settings/areas.json";

const root = join(import.meta.dir, "../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

/** Each place the old name was said about this page. A table column called "Status" (a row's state) is not the page. */
const OLD: Array<[string, RegExp]> = [
  ["frontend/src/shell/Routes.tsx", /"\/status": i18n\._\(\{ id: "Status"/],
  ["frontend/src/shell/pageHeaderTitle.tsx", /"\/status": \{[^}]*label: "Status"/],
  ["frontend/src/shell/tabIdentity.ts", /"\/status": "Status"/],
  ["frontend/src/shell/pages/StatusPage.tsx", /useTabItem\(i18n\._\(\{ id: "Status"/],
  ["frontend/src/shell/ActivityBell.tsx", /System status/],
  ["frontend/src/shell/BrowserAlerts.tsx", /Open Status\b/],
  ["frontend/src/apps/settings/CodingSettings.tsx", /Status page/],
  ["frontend/src/apps/code/TerminalPane.tsx", /Status page/],
  ["backend/src/lib/remoteStackSettings.ts", /Open Status\b/],
  ["backend/src/lib/hostGuardNotice.ts", /Open Status\b/],
  ["backend/src/lib/canary/checks.ts", /Open Status\b/],
  ["backend/src/routes/codeGateway.ts", /Status page/],
  ["backend/src/routes/operator.ts", /on the status page/],
  ["backend/src/lib/operatorEngine.ts", /on the status page/],
  ["docs/user/README.md", /Status page/],
  ["docs/user/status.md", /Status page|System status|full status page/],
  ["docs/user/coding-mode.md", /Status page/],
  ["docs/user/fix-a-problem.md", /\*\*Status\*\*|open Status\b/],
  ["docs/user/engine-computer.md", /\*\*Status\*\*/],
];

describe("systemHealthName", () => {
  test.each(OLD)("%s does not call the health page Status", (path, old) => {
    expect(read(path)).not.toMatch(old);
  });

  test("the settings link to the page is named System health and keeps its address", () => {
    const links: Array<{ label: string; href: string }> = [];
    JSON.stringify(areas, (_key, value) => { if (value && typeof value === "object" && value.href === "/status") links.push(value); return value; });
    expect(links.map((link) => link.label)).toEqual(["System health"]);
  });
});
