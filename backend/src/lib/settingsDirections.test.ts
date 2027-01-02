// A message that sends someone to "Settings, X, Y" names pages the menu really has: X a menu entry, Y a page under it.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { getSettingsAreas } from "./settingsAreas";
import { homeDirections } from "./diskPlan";

const root = join(import.meta.dir, "../../..");
// These point at the phone's, browser's or computer's own Settings app, not Home's.
const OTHER_SETTINGS_APPS = /Settings > (General|Security|Websites|Sound|Privacy & Security|Privacy and security|Me)\b|Account Settings, API Keys|Frigate under Settings, Users|ChatGPT[^.]*go to Settings, then Security/;
const OTHER_APP_FILES = /(micGate\.tsx|micPermission\.ts)$/;

type Section = { label: string; pages?: Array<{ label: string }> };
// The menu as Home serves it: the spec file plus the pages Home adds at run time.
const sections: Section[] = (getSettingsAreas() as unknown as { areas: Array<{ sections: Section[] }> }).areas.flatMap((area) => area.sections);

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return ["node_modules", "locales", "accept", "dev"].includes(entry.name) ? [] : files(path);
    return /\.(tsx?|json)$/.test(entry.name) && !/\.test\.|\.generated\./.test(entry.name) ? [path] : [];
  });
}

/** Why the text after "Settings" names no real page, or null when it does. */
function wrong(rest: string): string | null {
  const startsWith = (text: string, label: string) => text.startsWith(label) && !/^[A-Za-z]/.test(text.slice(label.length));
  const section = sections.find((one) => startsWith(rest, one.label));
  if (/models and media|media, AI and media/.test(rest)) return "doubled name";
  if (!section) return "no such menu entry";
  const next = /^(?:, then|,| >) (?=[A-Z])/.exec(rest.slice(section.label.length));
  if (!next) return null;
  const page = rest.slice(section.label.length + next[0].length);
  return section.pages?.some((one) => startsWith(page, one.label)) ? null : "no such page there";
}

describe("directions to Settings", () => {
  test("name a menu entry and page that exist", () => {
    const found: string[] = [];
    for (const dir of ["backend/src", "frontend/src", "shared"]) {
      for (const file of files(join(root, dir))) {
        if (OTHER_APP_FILES.test(file)) continue;
        // The disk plan is the Stack's verbatim table; Home reads its notes through homeDirections, so check what a person sees.
        const text = readFileSync(file, "utf8");
        const disk = file.endsWith("shared/diskPlan.json");
        // Most files never say Settings: skip their line by line scan, which ran past the time limit on a busy machine.
        if (!disk && !text.includes("Settings")) continue;
        (disk ? homeDirections(text) : text).split("\n").forEach((line, index) => {
          if (/^\s*(\/\/|\/?\*|\{\/\*)/.test(line) || OTHER_SETTINGS_APPS.test(line)) return;
          for (const match of line.matchAll(/\bSettings(?:, then|,| >| →) (?=[A-Z])/g)) {
            const rest = line.slice(match.index + match[0].length);
            const why = wrong(rest);
            if (why) found.push(`${relative(root, file)}:${index + 1}: ${why}: Settings, ${rest.slice(0, 50)}`);
          }
        });
      }
    }
    expect(found).toEqual([]);
  });
});
