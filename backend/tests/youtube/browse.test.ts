import { beforeEach, expect, test } from "bun:test";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { __setStackClientForTests } from "@/lib/stackEngine";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });
test("child channel rows are filtered before they leave Home", async () => {
  const owner = new TestClient(); await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const id = (await (await owner.post("/api/people", { displayName: "Pip", role: "child", secret: "0000" })).json() as { id: string }).id;
  const child = new TestClient(); await child.post("/api/auth/verify-secret", { personId: id, secret: "0000" });
  __setStackClientForTests({ youtubeChannel: async () => ({ header: { id: "UCabcdefghijabcdefghij12", title: "Fixture" }, items: [{ id: "aaaaaaaaaaa", type: "video", title: "Fixture" }] }) } as never);
  const result = await (await child.post("/api/media/web-video/channel", { id: "UCabcdefghijabcdefghij12", tab: "videos" })).json() as { items: unknown[] };
  expect(result.items).toEqual([]);
});
