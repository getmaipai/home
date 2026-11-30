import { afterEach, beforeEach, expect, test } from "bun:test";
import { PageNodeSchema } from "@/kit/schema/types";
import { getAppPage } from "@/lib/apps";
import { __resetPackageCachesForTests } from "@/lib/plugins";
import { owner } from "./support/testAuth";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());
afterEach(() => __resetPackageCachesForTests());

type Node = Record<string, any>;
const all = (nodes: Node[]): Node[] => nodes.flatMap((n) => [n, ...(n.main ? all(n.main) : []), ...(n.aside ? all(n.aside) : []), ...(n.tabs ? n.tabs.flatMap((t: { body: Node[] }) => all(t.body)) : [])]);

test("Video Create has History and How it works tabs; How it works is three numbered steps with a clip still each", async () => {
  const { client, row } = await owner();
  const res = await client.post("/api/plugins/video/data/recipes", { scope: "how-it-works" });
  expect(res.status).toBe(200);
  const rows = await res.json() as Array<{ id: string; title: string; subtitle: string; thumbnail: string; step: string }>;
  expect(rows.map((item) => [item.id, item.title, item.step])).toEqual([["describe", "Describe it", "1"], ["choose", "Pick a look", "2"], ["make", "Make it", "3"]]);
  for (const item of rows) { expect(item.subtitle.length).toBeGreaterThan(15); expect(item.thumbnail).toStartWith("/api/plugins/video/assets/"); }
  expect(JSON.stringify(rows)).not.toMatch(/\b(GB|RAM|memory|model|credits|pack)\b/i);
  const page = getAppPage(row, "video", "create");
  expect(page.ok).toBe(true);
  if (!page.ok) return;
  expect(PageNodeSchema.safeParse(page.value).success).toBe(true);
  const nodes = all((page.value as { body: Node[] }).body);
  expect(nodes.find((n) => n.type === "tabs")!.tabs.map((t: { label: string }) => t.label)).toEqual(["History", "How it works"]);
  expect(nodes.find((n) => n.type === "media_shelf" && n.bind?.params?.scope === "how-it-works")).toMatchObject({ item_index_field: "step", orientation: "vertical" });
});

test("the Video Home billboard answers rows that carry what it draws (backdrop, summary, channel)", async () => {
  const { client } = await owner();
  const res = await client.post("/api/plugins/video/data/featured", {});
  expect(res.status).toBe(200);
  for (const row of (await res.json()) as Array<Record<string, unknown>>) {
    if (row.channel === "your home") { expect(row.backdrop).toBe(row.thumbnail); expect(typeof row.summary).toBe("string"); }
  }
});
