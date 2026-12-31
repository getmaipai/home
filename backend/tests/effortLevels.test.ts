// PREP-52: chat and coding Boost and Max are thinking levels the Stack lists (GET /v1/models `effort_levels`). Home offers only what is listed,
// never to a minor or a guest, and leaves a Standard turn's engine request exactly as it was.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { people } from "@/db/schema";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { setHouseholdSettingValue } from "@/lib/settings";
import { authorizeTier, offeredChatTiers } from "@/lib/tiers";
import { offeredCodingTiers } from "@/lib/codingSessions";
import { __setEffortLevelsForTests, effortLevels, parseEffortLevels, refreshEffortLevels, sizeLevel } from "@/lib/effortLevels";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { startStackFixture } from "./stackFixture";
import type { PersonRow } from "@/types";
import type { ChatCompletionRequest } from "@maipai/spec/llm/ts/types.js";

const boost = { id: "boost" as const, thinking_budget_tokens: 50, reply_tokens: 0 };
const max = { id: "max" as const, thinking_budget_tokens: 90, reply_tokens: 0 };

let signedIn: TestClient | undefined;
beforeEach(() => { resetDb(); signedIn = undefined; });
afterEach(() => { __resetLlmSupervisorForTests(); __setStackClientForTests(null); delete process.env.MAIPAI_LLAMA_SERVER_URL; });

function addPerson(id: string, role: string): PersonRow {
  const now = new Date().toISOString();
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  return db.select().from(people).all().find((p) => p.id === id)!;
}

describe("what the Stack lists", () => {
  test("only well formed boost and max entries count", () => {
    expect(parseEffortLevels(undefined)).toEqual([]);
    expect(parseEffortLevels([{ id: "boost", thinking_budget_tokens: 8192, reply_tokens: 8192 }, { id: "ultra", thinking_budget_tokens: 1, reply_tokens: 1 }, { id: "max", thinking_budget_tokens: "x" }]))
      .toEqual([{ id: "boost", thinking_budget_tokens: 8192, reply_tokens: 8192 }]);
  });

  test("the chat entry and the coding entry are read from GET /v1/models", async () => {
    const stack = startStackFixture({
      "GET /v1/models": (req) => Response.json({ object: "list", data: new URL(req.url).searchParams.get("role") === "coding"
        ? [{ id: "served-coder", role: "coding", effort_levels: [max] }]
        : [{ id: "chat", effort_levels: [boost] }, { id: "coding" }] }),
    });
    __setStackClientForTests(stack.client);
    await refreshEffortLevels();
    expect(effortLevels("chat")).toEqual([boost]);
    expect(effortLevels("coding")).toEqual([max]);
    stack.stop();
  });

  test("a level's room is never below Standard's and stays within a quarter of the window each", () => {
    const big = { id: "max" as const, thinking_budget_tokens: 16384, reply_tokens: 16384 };
    expect(sizeLevel(big, { window: null, reply: 1536 })).toEqual({ budget: 16384, reply: 16384 });
    expect(sizeLevel(big, { window: 32768, reply: 1536 })).toEqual({ budget: 8192, reply: 8192 });
    expect(sizeLevel(big, { window: 4096, reply: 1536 })).toEqual({ budget: 1024, reply: 1536 });
  });
});

describe("who is offered a level", () => {
  test("nothing listed: Standard alone everywhere, even for the owner", () => {
    const owner = addPerson("person-owner001", "owner");
    for (const category of ["chat", "coding"] as const) expect(authorizeTier({ person: owner, category, requested: "max" }).tier).toBe("standard");
    expect(offeredChatTiers(owner)).toEqual(["standard"]);
    expect(offeredCodingTiers(owner).tiers).toEqual(["standard"]);
  });

  test("listed levels reach an owner; an adult gets Boost; a teen, child and guest get Standard", () => {
    __setEffortLevelsForTests({ chat: [boost, max], coding: [boost] });
    const owner = addPerson("person-owner001", "owner");
    expect(offeredChatTiers(owner)).toEqual(["standard", "boost", "max"]);
    expect(offeredCodingTiers(owner).tiers).toEqual(["standard", "boost"]);
    expect(offeredChatTiers(addPerson("person-adult001", "adult"))).toEqual(["standard", "boost"]);
    for (const role of ["teen", "child", "guest"]) expect(offeredChatTiers(addPerson(`person-${role}0001`, role))).toEqual(["standard"]);
  });
});

test("GET /api/turn/levels answers the person's own chat levels", async () => {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  __setEffortLevelsForTests({ chat: [boost] });
  expect(await (await client.get("/api/turn/levels")).json()).toEqual({ levels: ["standard", "boost"] });
});

async function turn(body: Record<string, unknown>): Promise<ChatCompletionRequest & Record<string, unknown>> {
  __resetLlmSupervisorForTests();
  const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
  const requests: ChatCompletionRequest[] = [];
  const stub = startStubLlmServer(0, { scriptedChatReply: (request) => { requests.push(request); return "Hello! How can I help?"; } });
  process.env.MAIPAI_LLAMA_SERVER_URL = stub.url;
  try {
    if (!signedIn) { signedIn = new TestClient(); await signedIn.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" }); }
    const client = signedIn;
    const res = await client.post("/api/turn", { surface: "chat", text: "hi", ...body });
    expect(res.status).toBe(200);
    return (requests.find((r) => r.stream === true) ?? requests[0]) as ChatCompletionRequest & Record<string, unknown>;
  } finally {
    await stub.stop();
    delete process.env.MAIPAI_LLAMA_SERVER_URL;
  }
}

describe("a chat turn", () => {
  beforeEach(() => { setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m"); });

  test("Standard is unchanged whether or not levels are listed", async () => {
    const bare = await turn({});
    __setEffortLevelsForTests({ chat: [boost, max] });
    const listed = await turn({});
    for (const request of [bare, listed]) {
      expect(request.level).toBeUndefined();
      expect(request.thinking_budget_tokens).toBeUndefined();
    }
    expect(listed.max_tokens).toBe(bare.max_tokens);
    expect(listed.chat_template_kwargs).toEqual(bare.chat_template_kwargs);
  });

  test("Boost sends the level with thinking on, and room for the reply plus the listed budget", async () => {
    const standard = (await turn({})).max_tokens!;
    __setEffortLevelsForTests({ chat: [{ id: "boost", thinking_budget_tokens: 50, reply_tokens: standard + 100 }] });
    const request = await turn({ level: "boost" });
    expect(request.level).toBe("boost");
    expect(request.chat_template_kwargs?.enable_thinking).toBe(true);
    expect(request.thinking_budget_tokens).toBeUndefined();
    expect(request.max_tokens).toBe(standard + 150);
  });

  test("a level the Stack does not list, and a spoken turn, send none", async () => {
    __setEffortLevelsForTests({ chat: [boost] });
    expect((await turn({ level: "max", text: "hi" })).level).not.toBe("max");
    expect((await turn({ level: "boost", spoken: true })).level).toBeUndefined();
  });
});
