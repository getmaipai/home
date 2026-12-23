// OPS-13 (part 3): the written turn route and the streaming turn route read one request schema (TurnRequest) and run one gate (gateTurnRequest).
// The same requests go to both routes here and must come back with the same status and the same plain-words error.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { setHouseholdSettingValue } from "@/lib/settings";
import { db } from "@/db";
import { people } from "@/db/schema";
import { useDefaultScriptedStack } from "./stackFixture";
import { withEngine } from "./turnMachine/modeHarness";
import { parseTurnRequest } from "@/lib/turnRequest";

beforeEach(() => {
  resetDb();
  useDefaultScriptedStack();
  setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m");
});
afterEach(() => {
  __resetLlmSupervisorForTests();
  delete process.env.MAIPAI_LLAMA_SERVER_URL;
});

async function household(): Promise<{ owner: TestClient; child: TestClient }> {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const made = (await (await owner.post("/api/people", { displayName: "Nova", role: "child" })).json()) as { id: string };
  expect(db.select().from(people).where(eq(people.id, made.id)).get()?.role).toBe("child");
  const child = new TestClient();
  await child.post("/api/auth/select", { personId: made.id });
  return { owner, child };
}

type Seen = { status: number; error: string | undefined; code: string | undefined };
async function seen(res: Response): Promise<Seen> {
  const text = await res.text();
  if (res.status === 200) return { status: 200, error: undefined, code: undefined };
  const line = text.split("\n").find((l) => l.trim()) ?? "{}";
  const body = JSON.parse(line) as { error?: string; code?: string };
  return { status: res.status, error: body.error, code: body.code };
}

const bigNoise = "x".repeat(70 * 1024);
const cases: { name: string; who: "owner" | "child"; body: unknown; status: number; error?: string }[] = [
  { name: "a plain valid turn", who: "owner", body: { surface: "chat", text: "hi" }, status: 200 },
  { name: "an unknown field is dropped, the turn still runs", who: "owner", body: { surface: "chat", text: "hi", surprise: { a: 1 } }, status: 200 },
  { name: "text of the wrong type", who: "owner", body: { surface: "chat", text: 5 }, status: 400, error: "Invalid turn request" },
  { name: "thinking of the wrong type", who: "owner", body: { surface: "chat", text: "hi", thinking: "yes" }, status: 400, error: "Invalid turn request" },
  { name: "conversation_id of the wrong type", who: "owner", body: { surface: "chat", text: "hi", conversation_id: 7 }, status: 400, error: "Invalid turn request" },
  { name: "temporary of the wrong type", who: "owner", body: { surface: "chat", text: "hi", temporary: "true" }, status: 400, error: "Invalid turn request" },
  { name: "malformed speaker evidence", who: "owner", body: { surface: "robot", text: "hi", speaker_evidence: { person: "bob", basis: "voice", level: "confirmed" } }, status: 400, error: "Invalid turn request" },
  { name: "a personality draft that cannot be read", who: "owner", body: { surface: "chat", text: "hi", try_draft: { nonsense: true } }, status: 400, error: "That draft could not be read. Check the personality choices and try again." },
  { name: "a child profile asking for a temporary chat", who: "child", body: { surface: "chat", text: "hi", temporary: true }, status: 403, error: "That one isn't available here. Try something else." },
  { name: "a child profile asking for bare mode", who: "child", body: { surface: "chat", text: "hi", bare: true }, status: 403, error: "bare mode is owner/admin only" },
  { name: "a child profile on the phone surface with a temporary chat", who: "child", body: { surface: "phone", text: "hi", temporary: true }, status: 403, error: "That one isn't available here. Try something else." },
  { name: "HOME-12: a known reply_language rides a valid turn", who: "owner", body: { surface: "chat", text: "hi", reply_language: "es" }, status: 200 },
  { name: "HOME-12: a free-text reply_language is a plain 400", who: "owner", body: { surface: "chat", text: "hi", reply_language: "answer like a pirate" }, status: 400, error: "Invalid turn request" },
  { name: "HOME-12: a reply_language of the wrong type is a plain 400", who: "owner", body: { surface: "chat", text: "hi", reply_language: 5 }, status: 400, error: "Invalid turn request" },
  { name: "HOME-12: a child's refused temporary chat is refused the same way with a reply_language", who: "child", body: { surface: "chat", text: "hi", temporary: true, reply_language: "es" }, status: 403, error: "That one isn't available here. Try something else." },
  { name: "an oversize body with no attachment", who: "owner", body: { surface: "chat", text: "hi", noise: bigNoise }, status: 413, error: "Payload Too Large" },
];

describe("the written turn and the streaming turn answer the same request the same way", () => {
  for (const c of cases) {
    test(c.name, async () => {
      const { owner, child } = await household();
      const client = c.who === "owner" ? owner : child;
      await withEngine(() => "Hello!", async () => {
        const written = await seen(await client.post("/api/turn", c.body));
        const streamed = await seen(await client.post("/api/turn/stream", c.body));
        expect(written.status).toBe(c.status);
        expect(streamed).toEqual(written);
        if (c.error !== undefined) expect(written.error).toBe(c.error);
      });
    });
  }
});

describe("HOME-12: reply_language never changes a gate", () => {
  const bodies: { name: string; who: "owner" | "child"; body: Record<string, unknown> }[] = [
    { name: "owner plain", who: "owner", body: { surface: "chat", text: "hi" } },
    { name: "owner spoken", who: "owner", body: { surface: "chat", text: "hi", spoken: true } },
    { name: "owner bare", who: "owner", body: { surface: "chat", text: "hi", bare: true } },
    { name: "child plain", who: "child", body: { surface: "chat", text: "hi" } },
    { name: "child temporary", who: "child", body: { surface: "chat", text: "hi", temporary: true } },
    { name: "child bare", who: "child", body: { surface: "chat", text: "hi", bare: true } },
    { name: "child phone temporary", who: "child", body: { surface: "phone", text: "hi", temporary: true } },
  ];
  for (const c of bodies) {
    test(`${c.name}: same status and error with and without the field, on both routes`, async () => {
      const { owner, child } = await household();
      const client = c.who === "owner" ? owner : child;
      await withEngine(() => "Hello!", async () => {
        for (const route of ["/api/turn", "/api/turn/stream"]) {
          const without = await seen(await client.post(route, c.body));
          const withField = await seen(await client.post(route, { ...c.body, reply_language: "es" }));
          expect(withField).toEqual(without);
        }
      });
    });
  }
});

describe("HOME-12: the engine sees the language line once on an adult turn, never on a child's", () => {
  const LINE = "Reply in French. Write the whole reply in French, whatever language the message is in.";
  const count = (seen: { messages: { content?: unknown }[] }[]) => seen.flatMap((r) => r.messages).map((m) => JSON.stringify(m.content)).join("\n").split(LINE).length - 1;
  for (const route of ["/api/turn", "/api/turn/stream"]) {
    for (const spoken of [false, true]) {
      test(`${route} spoken=${spoken}: an adult's request carries the line in the prompt`, async () => {
        const { owner } = await household();
        await withEngine(() => "Bonjour!", async (seen) => {
          const res = await owner.post(route, { surface: "chat", text: "hello", spoken, reply_language: "fr" });
          expect(res.status).toBe(200);
          await res.text();
          expect(count(seen)).toBeGreaterThan(0);
        });
      });
    }
    test(`${route}: a request without the field and a child's request carry no line`, async () => {
      const { owner, child } = await household();
      await withEngine(() => "Hello!", async (seen) => {
        for (const res of [await owner.post(route, { surface: "chat", text: "hello" }), await child.post(route, { surface: "chat", text: "hello", reply_language: "fr" })]) { expect(res.status).toBe(200); await res.text(); }
        expect(count(seen)).toBe(0);
      });
    });
  }
});

describe("parseTurnRequest", () => {
  test("keeps declared fields and drops unknown ones", () => {
    const out = parseTurnRequest({ text: "hi", surprise: 1, thinking: true });
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.request).toEqual({ text: "hi", thinking: true });
  });
  test("a body that is not an object reads as an empty request", () => {
    for (const raw of [null, [], "text", 4]) expect(parseTurnRequest(raw)).toEqual({ ok: true, request: {} });
  });
  test("HOME-12: reply_language keeps a known tag, reads null as left out, rejects anything else with invalid_input", () => {
    expect(parseTurnRequest({ reply_language: "fr" })).toEqual({ ok: true, request: { reply_language: "fr" } });
    expect(parseTurnRequest({ reply_language: null })).toEqual({ ok: true, request: {} });
    expect(parseTurnRequest({})).toEqual({ ok: true, request: {} });
    for (const bad of ["Spanish", "xx", "es-MX", "", "reply in pirate", 3, true, {}]) expect(parseTurnRequest({ reply_language: bad }), JSON.stringify(bad)).toEqual({ ok: false, status: 400, error: "Invalid turn request", code: "invalid_input" });
  });
  test("a null optional field reads as left out", () => {
    const out = parseTurnRequest({ conversation_id: null, thinking: null });
    expect(out).toEqual({ ok: true, request: {} });
  });
});

describe("the two handlers do not read the body themselves", () => {
  const src = readFileSync(join(import.meta.dir, "../src/routes/turn.ts"), "utf8");
  const written = src.slice(src.indexOf('turnRoutes.post("/", requireAuth'), src.indexOf('turnRoutes.post("/stream"'));
  const streamed = src.slice(src.indexOf('turnRoutes.post("/stream"'));
  test("neither handler calls c.req.json()", () => {
    expect(written.length).toBeGreaterThan(1000);
    expect(streamed.length).toBeGreaterThan(1000);
    expect(written).not.toContain("c.req.json");
    expect(streamed).not.toContain("c.req.json");
  });
  test("both call readTurnRequest and gateTurnRequest, and neither checks the temporary or bare gate itself", () => {
    for (const part of [written, streamed]) {
      expect(part).toContain("readTurnRequest(");
      expect(part).toContain("gateTurnRequest(");
      expect(part).not.toContain("canHaveTemporaryChat(");
      expect(part).not.toContain("robotTurnDropped(");
    }
  });
});
