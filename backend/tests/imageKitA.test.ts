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

test("Image Create is a control column beside the results with a history filmstrip; the Library grid has select mode with batch Delete", async () => {
  const { row } = await owner();
  const create = getAppPage(row, "image", "create");
  expect(create.ok).toBe(true);
  if (!create.ok) return;
  expect(PageNodeSchema.safeParse(create.value).success).toBe(true);
  const nodes = all((create.value as { body: Node[] }).body);
  expect(nodes.find((n) => n.type === "split_view")).toMatchObject({ aside_width: "control" });
  expect(nodes.find((n) => n.type === "media_shelf" && n.variant === "filmstrip")).toMatchObject({ heading: "History", bind: { source: "package", path: "recent" } });
  const library = getAppPage(row, "image", "index");
  expect(library.ok).toBe(true);
  if (!library.ok) return;
  expect(PageNodeSchema.safeParse(library.value).success).toBe(true);
  const shelf = all((library.value as { body: Node[] }).body).find((n) => n.type === "media_shelf" && n.bind?.path === "library")!;
  expect(shelf.row_actions.map((a: { label: string }) => a.label)).toEqual(["Share with", "Download", "Delete"]);
  expect(shelf.row_actions[2].action.call.fresh_confirm.action_label).toBe("Delete");
  expect(shelf.batch.actions[0]).toMatchObject({ label: "Delete", scope: "selected", variant: "destructive", action: { call: { target: "/api/plugins/image/actions/delete", args: { id: "{id}" } } } });
});

test("Create pages do not set aside_sheet: the panel composer docks itself on a phone (the kit refuses the pair)", async () => {
  const { row } = await owner();
  for (const app of ["image", "video"]) {
    const page = getAppPage(row, app, "create");
    expect(page.ok).toBe(true);
    if (!page.ok) continue;
    // Video Create no longer has a split view (its prompt console docks itself), so the rule is: no split view on a Create page sets aside_sheet.
    const splits = all((page.value as { body: Node[] }).body).filter((n) => n.type === "split_view");
    for (const split of splits) expect(split.aside_sheet, app).toBeUndefined();
  }
});
