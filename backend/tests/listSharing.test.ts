// HOUSEHOLD-02: a person's own list can be shared with chosen people, who add, tick and edit, and nothing more.
import { beforeEach, describe, expect, test } from "bun:test";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());

async function household() {
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const person = async (name: string, role: string) => {
    const made = (await (await owner.post("/api/people", { displayName: name, role, secret: "0000" })).json()) as { id: string };
    const client = new TestClient();
    await client.post("/api/auth/verify-secret", { personId: made.id, secret: "0000" });
    return { id: made.id, client };
  };
  return { owner, marlow: await person("Marlow", "adult"), iris: await person("Iris", "adult"), nova: await person("Nova", "child") };
}
const json = async (res: Response) => (await res.json()) as { id: string; items: Array<{ id: string; text: string }>; shared_with: string[] };
const share = (client: TestClient, id: string, people: string[]) => client.request(`/api/lists/${id}/shared-with`, { method: "PUT", body: { people } });

describe("sharing a list", () => {
  test("a chosen person adds, ticks and edits, and no one else sees it, the household owner included", async () => {
    const { owner, marlow, iris, nova } = await household();
    const list = await json(await marlow.client.post("/api/lists", { kind: "custom", title: "Gifts", scope: "person" }));
    expect((await nova.client.get(`/api/lists/${list.id}`)).status).toBe(404);
    expect((await share(marlow.client, list.id, [nova.id])).status).toBe(200);

    const added = await json(await nova.client.post(`/api/lists/${list.id}/items`, { text: "socks" }));
    const item = added.items[0]!.id;
    expect((await nova.client.request(`/api/lists/${list.id}/items/${item}`, { method: "PATCH", body: { done: true, text: "warm socks" } })).status).toBe(200);
    expect((await owner.get(`/api/lists/${list.id}`)).status).toBe(404);
    expect((await iris.client.get(`/api/lists/${list.id}`)).status).toBe(404);
    expect((await share(iris.client, list.id, [iris.id])).status).toBe(404);
  });

  test("renaming, deleting, sharing and removing stay the list owner's", async () => {
    const { marlow, iris } = await household();
    const list = await json(await marlow.client.post("/api/lists", { kind: "custom", title: "Gifts", scope: "person" }));
    const added = await json(await marlow.client.post(`/api/lists/${list.id}/items`, { text: "socks" }));
    await share(marlow.client, list.id, [iris.id]);
    const item = added.items[0]!.id;
    for (const [path, method, body] of [
      ["", "PATCH", { title: "Mine" }], ["", "DELETE", undefined], [`/items/${item}`, "DELETE", undefined], ["/clear", "POST", undefined], ["/clear-done", "POST", undefined],
    ] as const) {
      expect((await iris.client.request(`/api/lists/${list.id}${path}`, { method, ...(body ? { body } : {}) })).status).toBe(403);
    }
    expect((await share(iris.client, list.id, [])).status).toBe(403);
    expect((await json(await marlow.client.get(`/api/lists/${list.id}`))).items).toHaveLength(1);
  });

  test("a household list, the owner's own name, a stranger and a child's sharing are refused", async () => {
    const { marlow, nova } = await household();
    const home = await json(await marlow.client.post("/api/lists", { kind: "custom", title: "Home jobs" }));
    expect((await share(marlow.client, home.id, [nova.id])).status).toBe(400);
    const mine = await json(await marlow.client.post("/api/lists", { kind: "custom", title: "Gifts", scope: "person" }));
    expect((await share(marlow.client, mine.id, [marlow.id])).status).toBe(400);
    expect((await share(marlow.client, mine.id, ["person-nobody01"])).status).toBe(400);
    const theirs = await json(await nova.client.post("/api/lists", { kind: "custom", title: "Toys", scope: "person" }));
    expect((await share(nova.client, theirs.id, [marlow.id])).status).toBe(403);
    expect((await marlow.client.post("/api/lists", { kind: "custom", title: "For Nova", scope: "person", person: nova.id })).status).toBe(400);
  });
});
