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

test("video Create's two Details chips (Atmosphere, Pace and feeling) are quiet, off by default and fit within 16 chips", async () => {
  const { row } = await owner();
  const page = getAppPage(row, "video", "create");
  expect(page.ok).toBe(true);
  if (!page.ok) return;
  const bar = find(page.value, (node) => node.type === "prompt_bar") as { chips: Array<{ state: string; group?: string; icon?: string; default?: string; options: Array<{ value: string; label: string }> }> };
  expect(bar.chips.length).toBeLessThanOrEqual(16);
  const details = bar.chips.filter((chip) => chip.group === "Details");
  expect(details.map((chip) => chip.state)).toEqual(["card_atmosphere", "card_pace"]);
  for (const chip of details) { expect(chip.default).toBe("none"); expect(chip.options[0]).toEqual({ value: "none", label: "None" }); expect(typeof chip.icon).toBe("string"); }
  // the real controls are still there
  for (const state of ["seconds", "takes", "look", "camera", "template"]) expect(bar.chips.some((chip) => chip.state === state), state).toBe(true);
});

test("video Create's short popover lists open as tiles and the page still passes the kit schema", async () => {
  const { row } = await owner();
  const page = getAppPage(row, "video", "create");
  expect(page.ok).toBe(true);
  if (!page.ok) return;
  const bar = find(page.value, (node) => node.type === "prompt_bar") as { chips: Array<{ state: string; presentation?: string; variant?: string; kind?: string; options?: unknown[] }> };
  const chips = bar.chips as Array<{ state: string; icon_only?: boolean; fold?: boolean; group?: string; group_summary?: string }>;
  for (const state of ["orientation", "seconds", "look", "camera", "voices"]) expect(chips.find((chip) => chip.state === state)?.icon_only).toBe(false);
  for (const chip of chips) if (!["orientation", "seconds", "look", "camera", "voices"].includes(chip.state)) expect(chip.fold, chip.state).toBe(true);
  expect(chips.find((chip) => chip.state === "orientation")).toMatchObject({ group: "Frame", label: "Shape" });
  expect(chips.find((chip) => chip.state === "seconds")).toMatchObject({ group: "Frame", label: "Length" });
  for (const chip of bar.chips) if (chip.presentation === "popover" && chip.kind !== "slider" && (chip.options?.length ?? 99) <= 12) expect(chip.variant, chip.state).toBeDefined();
  expect(PageNodeSchema.safeParse(page.value).success).toBe(true);
});
