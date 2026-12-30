// A tool that ships a package is defined by that package's manifest.json: the registry reads its offer and arguments from it
// and states neither itself.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { REGISTERED_TOOLS } from "@/lib/toolRegistry";

const PACKAGES = join(import.meta.dir, "..", "packages");
const manifestPath = (id: string) => join(PACKAGES, id, "manifest.json");
const packaged = REGISTERED_TOOLS.filter((tool) => existsSync(manifestPath(tool.id)));
const source = readFileSync(join(import.meta.dir, "..", "src", "lib", "toolRegistry.ts"), "utf8");

describe("a packaged tool has one definition", () => {
  test("there are packaged tools to check", () => {
    expect(packaged.map((tool) => tool.id).sort()).toEqual(["calendar", "code", "house", "mail", "mealie", "money", "paperless", "uptime"]);
  });

  test("its offer is the manifest's own object, not a second copy", async () => {
    for (const tool of packaged) {
      const manifest = (await import(manifestPath(tool.id))).default;
      expect(tool.offer, tool.id).toBe(manifest.offer);
    }
  });

  test("its listed arguments follow the manifest", () => {
    for (const tool of packaged) {
      const { args } = JSON.parse(readFileSync(manifestPath(tool.id), "utf8"));
      const listed = tool.spec().args as { required: string[]; properties: Record<string, { type: string }> };
      expect(listed.required, tool.id).toEqual(args.required);
      for (const [name, property] of Object.entries(listed.properties)) expect(property.type, tool.id).toBe(args.properties[name].type);
    }
  });

  test("the registry writes out no offer or argument schema for it", () => {
    for (const tool of packaged) {
      const { offer } = JSON.parse(readFileSync(manifestPath(tool.id), "utf8"));
      expect(source, tool.id).not.toContain(`bench_row: "${offer.bench_row}"`);
      expect(source, tool.id).not.toContain(`gate: "${offer.gate}"`);
      expect(source, tool.id).toContain(`fromManifest(${tool.id}Manifest, `);
    }
  });
});
