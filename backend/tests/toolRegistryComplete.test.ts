// One place a chat tool is defined: lib/toolRegistry.ts. This fails if a tool is declared anywhere else or an old list comes back.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { HOUSEHOLD_TOOLS } from "@/lib/household";
import { NOTES_TOOL_IDS } from "@/lib/notes/tools";
import { REGISTERED_TOOLS, registeredTool } from "@/lib/toolRegistry";

const SRC = join(import.meta.dir, "..", "src");
const read = (path: string) => readFileSync(join(SRC, path), "utf8");
const sources = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter((path) => path.endsWith(".ts") && !path.endsWith(".test.ts"));
/** Every chat tool Home builds in itself. Package tools are declared by their manifest.json, which is their one place. */
const BUILT_IN = ["start_project", "self_knowledge", "read_item", "writing_format", "voiceover", "change_voice", "write_prompt", "video.frame_to_picture", "make_inspired_voice",
  "house", "uptime", "paperless", "mealie", "mail", "mail_lists", "calendar", "browser", "code", "assistant", "guided_step",
  ...HOUSEHOLD_TOOLS.map((tool) => tool.id), ...NOTES_TOOL_IDS];

describe("the tool registry is the only place a tool is declared", () => {
  test("every built-in tool is registered, once, and nothing else is", () => {
    expect(REGISTERED_TOOLS.map((tool) => tool.id).sort()).toEqual([...BUILT_IN].sort());
    for (const id of BUILT_IN) expect(registeredTool(id)?.id).toBe(id);
  });

  // Some also ship a package (the package host needs a manifest for their pages and permissions). The registry is what
  // the turn reads; the manifest's offer row must not drift from it, and no other registered tool may gain a manifest.
  test("a registered tool with a package does not declare a different offer there", () => {
    const packages = join(import.meta.dir, "..", "packages");
    const shared = REGISTERED_TOOLS.filter((tool) => existsSync(join(packages, tool.id, "manifest.json")));
    expect(shared.map((tool) => tool.id).sort()).toEqual(["calendar", "code", "house", "mail", "mealie", "money", "paperless", "uptime"]);
    for (const tool of shared) {
      const manifest = JSON.parse(readFileSync(join(packages, tool.id, "manifest.json"), "utf8"));
      if (manifest.offer) expect(manifest.offer, tool.id).toEqual(tool.offer);
    }
  });

  test("the old lists are gone", () => {
    expect(existsSync(join(SRC, "lib/household/offers.ts"))).toBe(false);
    for (const path of sources) {
      expect(read(path), path).not.toMatch(/VIRTUAL_TOOL_REGISTRY|HOUSEHOLD_OFFERS|VirtualToolRegistration/);
    }
    expect(read("lib/turnMachine/accountReadFollowup.ts")).not.toMatch(/READ_ACTIONS|APPROVAL_GATED_ACTIONS/);
  });

  test("the turn asks the registry for a tool's spec, not a branch per tool", () => {
    const source = read("lib/turnMachine/nodes/model.ts");
    const body = source.slice(source.indexOf("export function toolSpecFor"), source.indexOf("\n}\n", source.indexOf("export function toolSpecFor")));
    expect(body).toContain("registeredTool(id)");
    // What is left by name are package tools whose schema a turn adjusts.
    const named = [...body.matchAll(/id === (\w+|"[\w.]+")/g)].map((match) => match[1]).sort();
    expect(named).toEqual(['"edit_picture"', '"edit_video"', '"generate_image"', '"generate_video"', "MAKE_SPEECH_TOOL_ID"].sort());
  });

  test("account reads and follow-up asks come from the entries", () => {
    expect(REGISTERED_TOOLS.filter((tool) => tool.accountReads).map((tool) => [tool.id, tool.accountReads, tool.accountAsks ?? []])).toEqual([
      ["mail", ["search", "read", "who"], ["archive", "needs_action"]],
      ["mail_lists", ["senders", "vips", "rules_list"], ["unsubscribe"]],
      ["calendar", ["list", "free"], []],
    ]);
  });
});

// The registry imports the tool modules and they import back into it, so it must read nothing from them while it loads.
describe("loading order", () => {
  const imported = [...read("lib/toolRegistry.ts").matchAll(/^import \{[^\n]*\} from "(@\/[^"]+)";$/gm)].map((match) => match[1]!);
  test("any module the registry imports may be loaded first", () => {
    expect(imported.length).toBeGreaterThan(10);
    const broken: string[] = [];
    for (const module of [...imported, "@/lib/projects/tool", "@/lib/household", "@/lib/turnMachine/accountReadFollowup"]) {
      const run = Bun.spawnSync(["bun", "-e", `await import("${module}"); await import("@/lib/toolRegistry"); console.log("ok")`], { cwd: join(SRC, ".."), env: process.env as Record<string, string>, timeout: 30_000 });
      if (!run.stdout.toString().includes("ok")) broken.push(module);
    }
    expect(broken).toEqual([]);
  }, 120_000);
});
