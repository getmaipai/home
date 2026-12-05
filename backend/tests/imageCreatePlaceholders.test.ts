import { PageNodeSchema } from "@/kit/schema/types";
import { afterEach, beforeEach, expect, test } from "bun:test";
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

test("image shelves poll while a picture is being made (the rows carry a boolean, the kit compares its string)", async () => {
  const { row } = await owner();
  for (const id of ["recent", "creations"]) {
    const page = getAppPage(row, "image", id);
    expect(page.ok).toBe(true);
    if (!page.ok) continue;
    const shelf = find(page.value, (node) => node.type === "media_shelf" && (node.bind as { path?: string } | undefined)?.path === "recent");
    expect(shelf, id).toBeTruthy();
    expect((shelf!.poll_while as { field: string; values: string[] }).values, id).toContain("true");
  }
});

test("image Create shows an Advanced group of placeholder chips that never change what is sent", async () => {
  const { row } = await owner();
  const page = getAppPage(row, "image", "create");
  expect(page.ok).toBe(true);
  if (!page.ok) return;
  const bar = find(page.value, (node) => node.type === "prompt_bar") as { chips: Array<{ state: string; group?: string; icon?: string; icon_only?: boolean; label: string; options: Array<{ value: string; label: string; note?: string }> }>; submit: { call: { args: Record<string, unknown> } } };
  expect(bar.chips.length).toBeLessThanOrEqual(16); // the page schema refuses a prompt bar with more than 16 chips
  const advanced = bar.chips.filter((chip) => chip.group === "Advanced");
  // The recipe chips (light, angle, format) and the Strength chip come first; the placeholders follow and give way at the 16-chip cap (Seed yields first).
  const placeholders = advanced.map((chip) => chip.state).filter((state) => state.startsWith("adv_"));
  expect(placeholders).toEqual(["adv_model", "adv_size", "adv_steps"]);
  for (const chip of advanced.filter((item) => item.state.startsWith("adv_"))) {
    expect(chip.icon_only).not.toBe(true); // rows inside the popover need their name and value visible
    expect(typeof chip.icon).toBe("string");
    expect(chip.options.length).toBeGreaterThanOrEqual(1);
    expect(chip.options[0]!.note).toBeTruthy();
    expect(JSON.stringify(chip)).not.toMatch(/coming soon/i);
    expect(JSON.stringify(bar.submit)).not.toContain(chip.state);
  }
});

test("image Create's short lists (Shape, Pictures, Set) open as tiles, never as an empty dropdown", async () => {
  const { row } = await owner();
  const page = getAppPage(row, "image", "create");
  expect(page.ok).toBe(true);
  if (!page.ok) return;
  const bar = find(page.value, (node) => node.type === "prompt_bar") as { chips: Array<{ state: string; variant?: string }> };
  for (const state of ["shape", "count", "set", "template"]) expect(bar.chips.find((chip) => chip.state === state)?.variant, state).toBe("tiles");
  // The page must pass the kit schema or the app will not open ("Could not open this app").
  expect(PageNodeSchema.safeParse(page.value).success).toBe(true);
});

test("image Create's Shape tiles each carry a picture that exists in the package", async () => {
  const { packageAssetFile } = await import("@/lib/packageAssets");
  const { row } = await owner();
  const page = getAppPage(row, "image", "create");
  expect(page.ok).toBe(true);
  if (!page.ok) return;
  const bar = find(page.value, (node) => node.type === "prompt_bar") as { chips: Array<{ state: string; options: Array<{ value: string; media?: string }> }> };
  const shape = bar.chips.find((chip) => chip.state === "shape")!;
  expect(shape.options.length).toBeGreaterThanOrEqual(5);
  for (const option of shape.options) expect(packageAssetFile("image", option.media ?? ""), option.value).not.toBeNull();
  expect(PageNodeSchema.safeParse(page.value).success).toBe(true);
});

test("image Create's picture references sit in a grid with @Image names and the page still passes the kit schema", async () => {
  const { row } = await owner();
  const page = getAppPage(row, "image", "create");
  expect(page.ok).toBe(true);
  if (!page.ok) return;
  const bar = find(page.value, (node) => node.type === "prompt_bar") as { references: Array<{ state: string; placement?: string; mention?: string }> };
  expect(bar.references.find((ref) => ref.state === "reference")).toMatchObject({ placement: "grid", mention: "@Image {n}" });
  expect(PageNodeSchema.safeParse(page.value).success).toBe(true);
});
