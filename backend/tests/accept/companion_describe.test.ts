import { afterEach, beforeEach, expect, test } from "bun:test";
import { OpenAPIHono } from "@hono/zod-openapi";
import { createHash } from "node:crypto";
import { db } from "@/db";
import { people, sessions } from "@/db/schema";
import { companionsRoutes } from "@/routes/companions";
import { resetDb } from "../reset-db";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";

const app = new OpenAPIHono().route("/api/companions", companionsRoutes);
let token = "", childToken = "";
let stub: Awaited<ReturnType<typeof import("@maipai/spec/llm/ts/stubServer.js").startStubLlmServer>> | undefined;
let reply = "";
const model = () => JSON.stringify({ display_name: "Mira", tagline: "A curious guide", formality: "formal", complexity: "advanced", engagement: "curious", filler_density: "none", behavior: ["Asks thoughtful questions."] });
beforeEach(async () => {
  resetDb(); reply = model();
  const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
  stub = startStubLlmServer(0, { scriptedChatReply: () => reply }); process.env.MAIPAI_LLAMA_SERVER_URL = stub.url; __resetLlmSupervisorForTests();
  const now = new Date().toISOString();
  for (const [id, role] of [["adult-1", "adult"], ["child-1", "child"]] as const) { db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).run(); const value = `token-${id}`; db.insert(sessions).values({ id: `session-${id}`, personId: id, tokenHash: createHash("sha256").update(value).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: now }).run(); if (role === "adult") token = value; else childToken = value; }
});
afterEach(async () => { await stub?.stop(); stub = undefined; delete process.env.MAIPAI_LLAMA_SERVER_URL; __resetLlmSupervisorForTests(); });
async function post(path: string, value: unknown, session = token) { return app.request(`http://localhost/api/companions${path}`, { method: "POST", headers: { "content-type": "application/json", cookie: `session=${session}` }, body: JSON.stringify(value) }); }

test("describes a personality and validates individual fields", async () => {
  const good = await post("/describe", { description: "Mira is a curious and thoughtful guide" });
  expect(good.status).toBe(200); expect(await good.json()).toMatchObject({ source: "model", draft: { display_name: "Mira", tagline: "A curious guide", formality: "formal", behavior: ["Asks thoughtful questions."] } });
  reply = JSON.stringify({ ...JSON.parse(model()), formality: "rude" });
  const invalid = await post("/describe", { description: "Mira is curious" });
  expect(await invalid.json()).toMatchObject({ source: "model", draft: { formality: "neutral", complexity: "advanced", tagline: "A curious guide" } });
});

test("model failure returns a fixed editable fallback and child access is denied", async () => {
  await stub?.stop(); stub = undefined; delete process.env.MAIPAI_LLAMA_SERVER_URL; __resetLlmSupervisorForTests();
  const failed = await post("/describe", { description: "Meet Willow, a patient helper" });
  expect(await failed.json()).toMatchObject({ source: "default", draft: { display_name: "Meet", formality: "neutral", complexity: "standard", engagement: "balanced", filler_density: "light" } });
  expect((await post("/describe", { description: "A companion" }, childToken)).status).toBe(403);
});
