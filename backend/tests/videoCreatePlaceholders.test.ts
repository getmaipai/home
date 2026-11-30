import { afterEach, beforeEach, expect, test } from "bun:test";
import { PageNodeSchema } from "@/kit/schema/types";
import { getAppPage } from "@/lib/apps";
import { __resetPackageCachesForTests } from "@/lib/plugins";
import { owner } from "./support/testAuth";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());
afterEach(() => __resetPackageCachesForTests());

type Node = Record<string, unknown>;
function find(value: unknown, pick: (node: Node) => boolean): Node | undefined {
  if (Array.isArray(value)) { for (const item of value) { const hit = find(item, pick); if (hit) return hit; } return undefined; }
  if (!value || typeof value !== "object") return undefined;
  const node = value as Node;
  if (pick(node)) return node;
  for (const child of Object.values(node)) { const hit = find(child, pick); if (hit) return hit; }
  return undefined;
}

test("video Create shows two quiet icon-only placeholder chips (Resolution, Enhance) that are never sent and never push the bar past 16 chips", async () => {
  const { row } = await owner();
  const page = getAppPage(row, "video", "create");
  expect(page.ok).toBe(true);
  if (!page.ok) return;
  const bar = find(page.value, (node) => node.type === "prompt_bar") as { chips: Array<{ state: string; group?: string; icon?: string; icon_only?: boolean; options: Array<{ value: string; label: string; note?: string }> }>; submit: { call: { args: Record<string, unknown> } } };
  expect(bar.chips.length).toBeLessThanOrEqual(16);
  const placeholders = bar.chips.filter((chip) => chip.group === "Advanced");
  expect(placeholders.map((chip) => chip.state)).toEqual(["adv_resolution", "adv_enhance"]);
  for (const chip of placeholders) {
    expect(chip.icon_only).not.toBe(true); // rows inside the popover need their name and value visible
    expect(typeof chip.icon).toBe("string");
    expect(chip.options.length).toBeGreaterThanOrEqual(1);
    expect(chip.options[0]!.note).toBeTruthy();
    expect(JSON.stringify(chip)).not.toMatch(/coming soon/i);
    expect(JSON.stringify(bar.submit)).not.toContain(chip.state);
  }
  // the real controls are still there
  for (const state of ["seconds", "takes", "look", "camera", "template"]) expect(bar.chips.some((chip) => chip.state === state), state).toBe(true);
});

test("video Create's short popover lists open as tiles and the page still passes the kit schema", async () => {
  const { row } = await owner();
  const page = getAppPage(row, "video", "create");
  expect(page.ok).toBe(true);
  if (!page.ok) return;
  const bar = find(page.value, (node) => node.type === "prompt_bar") as { chips: Array<{ state: string; presentation?: string; variant?: string; kind?: string; options?: unknown[] }> };
  for (const chip of bar.chips) if (chip.presentation === "popover" && chip.kind !== "slider" && (chip.options?.length ?? 99) <= 12) expect(chip.variant, chip.state).toBeDefined();
  expect(PageNodeSchema.safeParse(page.value).success).toBe(true);
});
