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

test("Image Templates filter by category through the templates data", async () => {
  const { client } = await owner();
  const post = async (body: object) => await (await client.post("/api/plugins/image/data/templates", body)).json() as Array<{ id: string }>;
  const all = await post({});
  const art = await post({ category: "art" });
  expect(all.length).toBeGreaterThan(art.length);
  expect(art.length).toBeGreaterThan(0);
  expect((await post({ category: "all" })).length).toBe(all.length);
});

test("Image and Video Templates pages have a search box and still pass the kit schema", async () => {
  const { readFileSync } = await import("node:fs");
  for (const app of ["image", "video"]) {
    const text = readFileSync(new URL(`../packages/${app}/pages/templates.json`, import.meta.url), "utf8");
    expect(text, app).toContain('"search"');
    expect(PageNodeSchema.safeParse(JSON.parse(text)).success, app).toBe(true);
  }
});

test("Image Library All has a Sort control that reorders the pictures", async () => {
  const { row } = await owner();
  const names = (sort: string) => (imageAppData(row, "library", { sort }) as Array<{ title: string }>).map((item) => item.title);
  expect(names("newest")).toEqual([...names("oldest")].reverse());
  const a = names("name");
  expect(a).toEqual([...a].sort((x, y) => x.localeCompare(y, undefined, { sensitivity: "base" })));
  const { readFileSync } = await import("node:fs");
  const page = JSON.parse(readFileSync(new URL("../packages/image/pages/index.json", import.meta.url), "utf8"));
  expect(PageNodeSchema.safeParse(page).success).toBe(true);
  expect(JSON.stringify(page)).toContain('"$state.sort"');
});
