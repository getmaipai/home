import { afterEach, beforeEach, expect, test } from "bun:test";
import { PageNodeSchema } from "@/kit/schema/types";
import { getAppPage } from "@/lib/apps";
import { mediaAppDataRaw } from "@/lib/media/appHost";
import { __resetPackageCachesForTests } from "@/lib/plugins";
import { owner } from "./support/testAuth";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());
afterEach(() => __resetPackageCachesForTests());

const resourceWords = /\b(?:model|models|GB|RAM|credits?)\b/i;

async function checkPage(pageId: string, scope: string, example: string): Promise<void> {
  const { row } = await owner();
  const page = getAppPage(row, "video", pageId);
  expect(page.ok).toBe(true);
  if (!page.ok) return;
  const pageValue = page.value as { body: unknown };
  expect(PageNodeSchema.safeParse(pageValue).success).toBe(true);
  const how = (pageValue.body as Array<Record<string, unknown>>)[0];
  const split = how as { aside: Array<Record<string, unknown>> };
  const tabs = split.aside.find((node) => node.type === "tabs") as { tabs: Array<{ id: string; body: unknown[] }> };
  const tab = tabs.tabs.find((item) => item.id === "how");
  expect(tab).toBeDefined();
  const shelf = tab!.body.find((node) => (node as Record<string, unknown>).type === "list") as Record<string, unknown>;
  const bind = shelf.bind as { params: { scope: string } };
  const rows = mediaAppDataRaw(row, "video", "recipes", { scope: bind.params.scope }) as Array<Record<string, unknown>> | null;
  expect(bind.params.scope).toBe(scope);
  expect(Array.isArray(rows) ? rows.length : 0).toBeGreaterThanOrEqual(3);
  expect(rows?.map((item) => item.step)).toEqual(["1", "2", "3"]);
  const text = JSON.stringify([shelf, rows, tab!.body]);
  expect(text).not.toMatch(resourceWords);
  expect(text).toContain(example);
}

test("Captions How it works has three plain steps and a usable example", async () => checkPage("captions", "captions-how-it-works", "0:03-0:06 Welcome home."));
test("Swap How it works has three plain steps and a usable example", async () => checkPage("swap", "swap-how-it-works", "Use the person in my cast in this clip."));
test("Voiceover How it works has three plain steps and a usable example", async () => checkPage("voiceover", "voiceover-how-it-works", "The train leaves in five minutes."));
test("Talking avatar How it works has three plain steps and a usable example", async () => checkPage("talking-avatar", "talking-avatar-how-it-works", "Thanks for coming by. I'll see you soon."));
