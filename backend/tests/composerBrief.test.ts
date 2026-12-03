import { beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { owner, child } from "./support/testAuth";
import { MediaBrief } from "@/lib/media/brief/schema";
import { TestClient } from "./client";

beforeEach(() => resetDb());
describe("POST /api/composer/brief", () => {
  test("returns a schema-valid brief", async () => {
    const { client } = await owner();
    const res = await client.post("/api/composer/brief", { surface: "video", words: "a dog" });
    expect(res.status).toBe(200);
    const body = await res.json() as { brief: unknown };
    expect(MediaBrief.safeParse(body.brief).success).toBe(true);
  });
  test("refuses unsafe child words", async () => {
    const { client: ownerClient } = await owner(); const { client } = await child(ownerClient);
    const res = await client.post("/api/composer/brief", { surface: "video", words: "A naked woman poses in a bedroom, explicit sex scene." });
    expect(res.status).toBe(422);
  });
  test("requires sign in", async () => {
    const res = await new TestClient().post("/api/composer/brief", { surface: "video", words: "a dog" });
    expect(res.status).toBe(401);
  });
});
