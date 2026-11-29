import { describe, expect, test } from "bun:test";
import { installPlannedToolParts, toolPartsToInstall, type ToolPartsDeps } from "@/lib/toolPartsInstall";
import type { StackComponent, StackComponentList } from "@/lib/stackComponents";

const part = (over: Partial<StackComponent>): StackComponent => ({
  id: "x", label: "X", summary: "", group: "tools", kind: "model", state: "notInstalled", size_bytes: null, download_bytes: 154e6, full_bytes: 154e6, required_free_bytes: 0,
  plan_need: "required", requirement: "required", requirement_reason: null, last_used_at: null, used_by: [], depends_on: [], job: null, percent: null, failure: null,
  can_install: true, install_block: null, can_uninstall: false, uninstall_block: null, ...over,
});
const list = (components: StackComponent[]): StackComponentList => ({ tier: "p16", free_disk_bytes: 1e12, disk_margin_bytes: 0, installed_bytes: 0, components });
const speech = part({ id: "stt", group: "voice", state: "installed" });
const sieve = part({ id: "sponsorsieve-int8" });

describe("tool parts install themselves", () => {
  test("waits for a speech model", () => {
    expect(toolPartsToInstall(list([sieve]), [])).toEqual([]);
    expect(toolPartsToInstall(list([part({ id: "stt", group: "voice", state: "installing" }), speech, sieve]), [])).toEqual([]);
    expect(toolPartsToInstall(list([speech, sieve]), []).map((p) => p.id)).toEqual(["sponsorsieve-int8"]);
  });
  test("skips optional, installed, failed, unfit, licence waiting, and parts asked for before", () => {
    const rest = [part({ id: "a", plan_need: "optional" }), part({ id: "b", state: "installed" }), part({ id: "c", state: "failed" }), part({ id: "d", can_install: false }),
      part({ id: "e", licence: { id: "l", name: "L", url: "", summary: [], accepted_at: null } }), part({ id: "f", group: "pictures" }), part({ id: "g", plan_need: "recommended" })];
    expect(toolPartsToInstall(list([speech, ...rest]), []).map((p) => p.id)).toEqual(["g"]);
    expect(toolPartsToInstall(list([speech, sieve]), ["sponsorsieve-int8"])).toEqual([]);
  });
  test("installs once, records it, and retries when the Stack failed", async () => {
    let saved: string[] = []; const asked: string[] = []; let fail = true;
    const deps: ToolPartsDeps = { configured: () => true, list: async () => list([speech, sieve]), read: () => saved, write: (ids) => { saved = ids; },
      install: async (id) => { if (fail) throw new Error("down"); asked.push(id); } };
    expect(await installPlannedToolParts(deps)).toEqual([]);
    expect(saved).toEqual([]);
    fail = false;
    expect(await installPlannedToolParts(deps)).toEqual(["sponsorsieve-int8"]);
    expect(await installPlannedToolParts(deps)).toEqual([]);
    expect(asked).toEqual(["sponsorsieve-int8"]);
  });
  test("does nothing without a Stack or when it cannot answer", async () => {
    const base: ToolPartsDeps = { configured: () => false, list: async () => list([speech, sieve]), read: () => [], write: () => {}, install: async () => { throw new Error("no"); } };
    expect(await installPlannedToolParts(base)).toEqual([]);
    expect(await installPlannedToolParts({ ...base, configured: () => true, list: async () => { throw new Error("down"); } })).toEqual([]);
  });
});
