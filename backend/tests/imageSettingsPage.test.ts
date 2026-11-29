import { afterEach, beforeEach, expect, test } from "bun:test";
import { getAppPage, sidebarFor } from "@/lib/apps";
import { loadManifestOnly, __resetPackageCachesForTests } from "@/lib/plugins";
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

test("Image has a Settings page with Engine, Models, History and About tabs, in plain words (no sizes or resource words)", async () => {
  const { row } = await owner();
  const loaded = loadManifestOnly("image");
  expect(loaded.ok).toBe(true);
  if (!loaded.ok) return;
  const pages = (loaded.value.contributes as { pages: Array<{ id: string; label: string; icon: string; module: string }> }).pages;
  expect(pages.find((page) => page.id === "settings")).toMatchObject({ label: "Settings", module: "settings" });
  const page = getAppPage(row, "image", "settings");
  expect(page.ok).toBe(true);
  if (!page.ok) return;
  const tabs = find(page.value, (node) => node.type === "tabs") as { tabs: Array<{ label: string; body: unknown[] }> };
  expect(tabs.tabs.map((tab) => tab.label)).toEqual(["Engine", "Models", "History", "About"]);
  for (const tab of tabs.tabs) expect(tab.body.length).toBeGreaterThan(0);
  expect(JSON.stringify(page.value)).not.toMatch(/\b(GB|RAM|memory|credits|pack)\b/i);
  expect(JSON.stringify(page.value)).not.toMatch(/coming soon/i);
  expect(sidebarFor(row).length).toBeGreaterThan(0);
});
