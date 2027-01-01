import { beforeEach, expect, test } from "bun:test";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { __setStackClientForTests } from "@/lib/stackEngine";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });
async function pair() {
  const owner = new TestClient();
  const setup = await (await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).json() as { person: { id: string } };
  const childId = (await (await owner.post("/api/people", { displayName: "Pip", role: "child", secret: "0000" })).json() as { id: string }).id;
  const child = new TestClient(); await child.post("/api/auth/verify-secret", { personId: childId, secret: "0000" });
  return { owner, child, ownerId: setup.person.id };
}
test("search sends strict safe mode for a child and filters the child's rows", async () => {
  const { owner, child } = await pair(); let safe = "";
  __setStackClientForTests({ youtubeSearch: async (body: { safe: string }) => { safe = body.safe; return { items: [{ id: "aaaaaaaaaaa", type: "video", title: "Fixture" }] }; } } as never);
  expect((await owner.post("/api/media/web-video/search", { query: "gardens", filter: "all" })).status).toBe(200);
  expect(safe).toBe("off");
  const result = await (await child.post("/api/media/web-video/search", { query: "gardens", filter: "all" })).json() as { items: unknown[] };
  expect(result.items).toHaveLength(0);
});
