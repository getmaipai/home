// MEAL-TO-LIST: recipe ingredients are read first, and only the approved call writes them to the shopping list.
import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../reset-db";
import { createBenchPeople } from "../../scripts/bench/conversationRunner";
import { planMealieShopping, runMealieTool, type MealieDeps } from "@/lib/mealie/tool";
import { findOrCreateStandingList, getList } from "@/lib/lists";
import type { ConnectorInstance } from "@/lib/connectors/instances";

let people: ReturnType<typeof createBenchPeople>;
beforeEach(() => {
  resetDb();
  people = createBenchPeople();
});

const deps: MealieDeps = {
  instances: () => [{ id: "m" } as unknown as ConnectorInstance],
  fetch: async () => ({ ok: true, value: [{ name: "Pancakes", slug: "pancakes" }] }),
  ingredients: async () => ({ ok: true, value: ["2 eggs", "1 cup flour", "2 eggs"] }),
};
const onList = () => { const got = getList(people.owner, findOrCreateStandingList("shopping").id); return got.ok && got.value ? got.value.items.map((i) => i.text) : []; };

test("the plan names the lines once each and writes nothing", async () => {
  expect(await planMealieShopping("pancakes", deps)).toEqual({ ok: true, items: ["2 eggs", "1 cup flour"], more: 0 });
  expect(onList()).toEqual([]);
});

test("only the resumed yes writes the shown lines", async () => {
  const args = { action: "add_to_list", items: ["2 eggs", "1 cup flour"] };
  const unasked = await runMealieTool({ actor: people.owner, band: "adult", args, callId: "call-1", deps });
  expect(unasked.status).toBe("rejected");
  expect(onList()).toEqual([]);
  const yes = await runMealieTool({ actor: people.owner, band: "adult", args, callId: "resumed:mealie", deps });
  expect(yes.status).toBe("succeeded");
  expect(onList()).toEqual(["2 eggs", "1 cup flour"]);
});

test("a child cannot", async () => {
  const out = await runMealieTool({ actor: people.child, band: "child", args: { action: "add_to_list", items: ["x"] }, callId: "resumed:mealie", deps });
  expect(out.status).toBe("rejected");
});
