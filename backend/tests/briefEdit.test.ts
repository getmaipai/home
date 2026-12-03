import { beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { owner } from "./support/testAuth";
import { TestClient } from "./client";
import { buildEditBrief, argsWithEditBrief } from "@/lib/media/brief/edit";

beforeEach(() => resetDb());
describe("edit brief handoff", () => {
  test("composer asks one question then resolves the chosen target", async () => {
    const { client } = await owner();
    const ask = await client.post("/api/composer/brief", { surface: "edit", words: "make it cooler" });
    expect(ask.status).toBe(200);
    const first = await ask.json() as { brief: { question: { options: string[] } } };
    expect(first.brief.question.options).toHaveLength(3);
    const answered = await client.post("/api/composer/brief", { surface: "edit", words: "make it cooler", answer: "Cooler colors" });
    const body = await answered.json() as { brief: { edit: { target_aspect: string } } };
    expect(body.brief.edit.target_aspect).toBe("color");
  });
  test("valid briefs adapt arguments while absent briefs preserve today's args", () => {
    const picture = buildEditBrief({ words: "make it brighter", media: "picture", lane: "general" }).brief;
    expect(argsWithEditBrief({ prompt: "make it brighter", brief: picture }, "picture").prompt).toBe("Make the light brighter, keeping the person, pose, framing and background the same.");
    const video = buildEditBrief({ words: "make it look like an old film", media: "video", lane: "general" }).brief;
    expect(argsWithEditBrief({ clip: "latest", brief: video }, "video")).toMatchObject({ clip: "latest", change: "film_look" });
    expect(argsWithEditBrief({ prompt: "make it brighter" }, "picture")).toEqual({ prompt: "make it brighter" });
  });
  test("requires sign in", async () => {
    expect((await new TestClient().post("/api/composer/brief", { surface: "edit", words: "make it cooler" })).status).toBe(401);
  });
});
