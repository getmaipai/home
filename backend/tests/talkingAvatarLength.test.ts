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

test("Talking avatar: the Length chip's value is sent with Make", async () => {
  const { row } = await owner();
  const page = getAppPage(row, "video", "talking-avatar");
  expect(page.ok).toBe(true);
  if (!page.ok) return;
  const bar = find(page.value, (node) => node.type === "prompt_bar") as { chips: Array<{ state: string }>; submit: { call: { args: Record<string, unknown> } } };
  expect(bar.chips.some((chip) => chip.state === "seconds")).toBe(true);
  expect(bar.submit.call.args.seconds).toBe("{seconds}");
});
