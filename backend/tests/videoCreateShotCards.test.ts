import { afterEach, beforeEach, expect, test } from "bun:test";
import { getAppPage } from "@/lib/apps";
import { __resetPackageCachesForTests } from "@/lib/plugins";
import { readMakeBody } from "@/lib/videos/make";
import { listFragments } from "@/lib/media/templates";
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

test("every shot chip on the video Create bar rides in the submit arguments", async () => {
  const { row } = await owner();
  const page = getAppPage(row, "video", "create");
  expect(page.ok).toBe(true);
  if (!page.ok) return;
  const bar = find(page.value, (node) => node.type === "prompt_bar") as { chips: Array<{ state: string }>; submit: { call: { args: Record<string, unknown> } } };
  const cards = bar.chips.filter((chip) => chip.state.startsWith("card_"));
  expect(cards.length).toBeGreaterThan(0);
  for (const chip of cards) expect(bar.submit.call.args[chip.state], chip.state).toBe(`{${chip.state}}`);
});

test("readMakeBody turns chosen shot cards into words in the prompt and ignores None and unfilled blanks", async () => {
  const { row } = await owner();
  const light = listFragments({ actor: row, group: "light" })[0];
  expect(light).toBeTruthy();
  const made = readMakeBody({ prompt: "A fox runs through snow", card_light: light!.id, card_grade: "none", card_look: "{card_look}" });
  expect(made.ok).toBe(true);
  if (!made.ok) return;
  expect(made.body.prompt).toContain("A fox runs through snow");
  expect(made.body.prompt).toContain(light!.prompt);
  const plain = readMakeBody({ prompt: "A fox runs through snow", card_light: "none" });
  expect(plain.ok && plain.body.prompt).toBe("A fox runs through snow");
});
