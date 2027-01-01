import { beforeEach, expect, test } from "bun:test";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { __setStackClientForTests } from "@/lib/stackEngine";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });
test("a child cannot fetch comments for an unlisted video", async () => {
  const owner = new TestClient(); await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const id = (await (await owner.post("/api/people", { displayName: "Pip", role: "child", secret: "0000" })).json() as { id: string }).id;
  const child = new TestClient(); await child.post("/api/auth/verify-secret", { personId: id, secret: "0000" });
  let asked = 0; __setStackClientForTests({ youtubeComments: async () => { asked++; return { items: [{ id: "comment-1", type: "comment", text: "Hello" }] }; } } as never);
  const result = await (await child.post("/api/media/web-video/comments", { video: "aaaaaaaaaaa" })).json() as { items: unknown[] };
  expect(result.items).toEqual([]); expect(asked).toBe(0);
});
