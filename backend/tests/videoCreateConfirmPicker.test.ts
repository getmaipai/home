import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { PageNodeSchema } from "@/kit/schema/types";

const load = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8")) as Record<string, unknown>;
const findNodes = (nodes: unknown, match: (node: Record<string, unknown>) => boolean, out: Array<Record<string, unknown>> = []): Array<Record<string, unknown>> => {
  if (Array.isArray(nodes)) for (const item of nodes) findNodes(item, match, out);
  else if (nodes && typeof nodes === "object") {
    const node = nodes as Record<string, unknown>;
    if (match(node)) out.push(node);
    for (const value of Object.values(node)) findNodes(value, match, out);
  }
  return out;
};

test("Video Create asks before a long or Max-quality video, and the page passes the pinned schema", () => {
  const page = load("../packages/video/pages/create.json");
  expect(PageNodeSchema.safeParse(page).success).toBe(true);
  const bar = findNodes(page.body, (n) => n.type === "prompt_bar")[0] as { confirm?: { when: Array<Record<string, unknown>>; title: string } };
  expect(bar.confirm?.title).toBe("Start this video?");
  expect(bar.confirm?.when).toEqual([{ state: "seconds", gte: 10 }, { state: "tier", eq: "max" }]);
});

test("the Library channel picker hides when there are no channels", () => {
  const page = load("../packages/video/pages/library.json");
  expect(PageNodeSchema.safeParse(page).success).toBe(true);
  const picker = findNodes(page.body, (n) => n.type === "picker" && n.state === "channel")[0];
  expect(picker?.hide_when_empty).toBe(true);
  expect(findNodes(page.body, (n) => typeof n.condition === "string" && n.condition.includes("!="))).toEqual([]);
});
