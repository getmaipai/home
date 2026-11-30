import { afterEach, beforeEach, expect, test } from "bun:test";
import { PageNodeSchema } from "@/kit/schema/types";
import { appRouteAllowed, getAppPage } from "@/lib/apps";
import { imageAppData } from "@/lib/imageApp";
import { __resetPackageCachesForTests } from "@/lib/plugins";
import { owner } from "./support/testAuth";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());
afterEach(() => __resetPackageCachesForTests());

type Node = Record<string, any>;
const all = (nodes: Node[]): Node[] => nodes.flatMap((n) => [n, ...(n.main ? all(n.main) : []), ...(n.aside ? all(n.aside) : []), ...(n.tabs ? n.tabs.flatMap((t: { body: Node[] }) => all(t.body)) : [])]);

test("Image Create has History and How it works tabs; How it works is three numbered steps with a picture each", async () => {
  const { row } = await owner();
  expect(appRouteAllowed(row, "image", "data", "how-it-works")).toBe(true);
  const rows = imageAppData(row, "how-it-works", {}) as Array<{ id: string; title: string; subtitle: string; thumbnail: string }>;
  expect(rows.map((item) => item.id)).toEqual(["describe", "choose", "make"]);
  expect(rows.map((item) => item.title)).toEqual(["Describe it", "Pick a look", "Make it"]);
  for (const item of rows) { expect(item.subtitle.length).toBeGreaterThan(15); expect(typeof item.thumbnail).toBe("string"); }
  const page = getAppPage(row, "image", "create");
  expect(page.ok).toBe(true);
  if (!page.ok) return;
  expect(PageNodeSchema.safeParse(page.value).success).toBe(true);
  const nodes = all((page.value as { body: Node[] }).body);
  const tabs = nodes.find((n) => n.type === "tabs")!;
  expect(tabs.tabs.map((t: { label: string }) => t.label)).toEqual(["History", "How it works"]);
  expect(nodes.find((n) => n.type === "media_shelf" && n.bind?.path === "how-it-works")).toMatchObject({ item_index_field: "step" });
});
