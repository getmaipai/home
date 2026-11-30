// WRITE-IT-01: POST /api/composer/write. The written paragraph is only text; typed words and written text both go through the filter door.
import { beforeEach, afterEach, describe, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { owner, child } from "./support/testAuth";
import { __setWriterRunnerForTests } from "@/lib/media/promptWriter";

beforeEach(() => resetDb());
afterEach(() => __setWriterRunnerForTests(null));

describe("POST /api/composer/write", () => {
  test("a few words (or none) come back as one written paragraph, and the brief reaches the model", async () => {
    const { client } = await owner();
    let brief = "";
    __setWriterRunnerForTests(async (messages) => { brief = messages.map((m) => m.content).join("\n"); return { ok: true, text: "A small terrier runs along a quiet beach at dawn, soft light on the waves." }; });
    const res = await client.post("/api/composer/write", { surface: "video", words: "a dog runs", seconds: 8, chips: { look: "natural" } });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { text: string }).text).toContain("terrier");
    expect(brief).toContain("a dog runs");
    expect(brief).toContain("8 seconds");
    const empty = await client.post("/api/composer/write", { surface: "image" });
    expect(empty.status).toBe(200);
    expect(brief.toLowerCase()).toContain("nothing typed");
  });
  test("the writer not being ready is one plain 503, never a made clip", async () => {
    const { client } = await owner();
    __setWriterRunnerForTests(async () => ({ ok: false, unavailable: true }));
    const res = await client.post("/api/composer/write", { surface: "video", words: "a dog runs" });
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toContain("not ready");
  });
  test("written text that a child may not have is refused like typed text", async () => {
    const { client: ownerClient } = await owner();
    const { client } = await child(ownerClient);
    __setWriterRunnerForTests(async () => ({ ok: true, text: "A naked woman poses in a bedroom, explicit sex scene." }));
    const res = await client.post("/api/composer/write", { surface: "video", words: "a dog runs" });
    expect(res.status).toBe(422);
  });
});
