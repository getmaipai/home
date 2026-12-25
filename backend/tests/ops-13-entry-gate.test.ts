// OPS-13 (part 4): every other entry that begins a turn (the OpenAI-shaped API, the Wyoming voice satellite, the skill try box) asks the
// same shared gate (lib/turnGate.ts) the two chat routes ask, instead of keeping its own copy of the rate budget and the
// temporary-chat rule. The accept and refuse results below were measured on the code before the move and must not change.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { PERSON_TURN_BUDGET, personWithinTurnBudget } from "@/lib/llm";
import { issueApiToken } from "@/lib/apiKeys";
import { sqlite } from "@/db";
import { newPersonId, randomSuffix } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import { NOT_AVAILABLE_HERE } from "@/lib/notAvailable";
import { startWyomingServer, type WyomingServerHandle } from "@/lib/wyomingServer";
import { WyomingFramer, encodeWyomingMessage, type WyomingMessage } from "@/lib/wyoming";
import { gateTurnBudget, gateTemporaryTurn, gateExternalTurn } from "@/lib/turnGate";
import type { PersonRow } from "@/types";

const ROLES = ["owner", "admin", "adult", "teen", "child", "guest"] as const;
type Role = (typeof ROLES)[number];
const MAY_BE_TEMPORARY: Record<Role, boolean> = { owner: true, admin: true, adult: true, teen: false, child: false, guest: false };

let server: WyomingServerHandle | undefined;

beforeEach(() => {
  resetDb();
  __resetThrottleForTests();
  __resetRateLimiterForTests();
});
afterEach(() => {
  __resetLlmSupervisorForTests();
  server?.stop();
  server = undefined;
});

function makePerson(role: Role): string {
  const id = newPersonId();
  const now = new Date().toISOString();
  sqlite
    .query("INSERT INTO people (id, display_name, role, avatar_seed, source, local_only, created_at, updated_at, hlc) VALUES (?, ?, ?, ?, 'test', 0, ?, ?, ?)")
    .run(id, "Sprout", role, randomSuffix(12), now, now, nextHlc());
  return id;
}
function personRow(id: string): PersonRow {
  return sqlite.query("SELECT * FROM people WHERE id = ?").get(id) as unknown as PersonRow;
}

describe("the shared gate functions", () => {
  for (const role of ROLES) {
    test(`${role}: temporary is ${MAY_BE_TEMPORARY[role] ? "allowed" : "refused with the plain line"}, a plain turn is allowed`, () => {
      const actor = personRow(makePerson(role));
      expect(gateTemporaryTurn(actor, false)).toEqual({ ok: true });
      const temporary = gateTemporaryTurn(actor, true);
      if (MAY_BE_TEMPORARY[role]) expect(temporary).toEqual({ ok: true });
      else expect(temporary).toEqual({ ok: false, status: 403, error: NOT_AVAILABLE_HERE });
    });
  }
  test("the budget refuses the sixth quick turn and says so in the shared words", () => {
    const actor = personRow(makePerson("adult"));
    for (let i = 0; i < PERSON_TURN_BUDGET.capacity; i++) expect(gateTurnBudget(actor)).toEqual({ ok: true });
    expect(gateTurnBudget(actor)).toEqual({ ok: false, status: 429, error: "Too many requests too quickly.", code: "turn_rate_limited" });
  });
  test("gateExternalTurn checks the budget first, then the temporary rule", () => {
    const child = personRow(makePerson("child"));
    expect(gateExternalTurn(child, { temporary: true })).toMatchObject({ ok: false, status: 403 });
    for (let i = 0; i < PERSON_TURN_BUDGET.capacity; i++) personWithinTurnBudget(child.id);
    expect(gateExternalTurn(child, { temporary: true })).toMatchObject({ ok: false, status: 429 });
  });
});

describe("POST /v1/chat/completions keeps its accept and refuse results", () => {
  async function post(role: Role, body: Record<string, unknown>, headers: Record<string, string> = {}): Promise<{ status: number; message?: string; code?: string }> {
    const token = issueApiToken(makePerson(role));
    const res = await new TestClient().request("/v1/chat/completions", { method: "POST", body, headers: { authorization: `Bearer ${token}`, ...headers } });
    const json = (await res.json().catch(() => ({}))) as { error?: { message?: string; code?: string } | string; code?: string };
    if (typeof json.error === "object") return { status: res.status, message: json.error?.message, code: json.error?.code };
    return { status: res.status, message: json.error, code: json.code };
  }
  for (const role of ROLES) {
    test(`${role}: temporary in the body and in the header are ${MAY_BE_TEMPORARY[role] ? "not refused by the gate" : "refused 403"}`, async () => {
      const inBody = await post(role, { messages: [{ role: "user", content: "hi" }], temporary: true });
      const inHeader = await post(role, { messages: [{ role: "user", content: "hi" }] }, { "x-maipai-temporary": "true" });
      for (const got of [inBody, inHeader]) {
        if (MAY_BE_TEMPORARY[role]) expect(got.status).not.toBe(403);
        else expect(got).toEqual({ status: 403, message: NOT_AVAILABLE_HERE, code: "forbidden" });
      }
    });
    test(`${role}: no user message is a 400 before the temporary rule, whoever asks`, async () => {
      const got = await post(role, { messages: [], temporary: true });
      expect(got.status).toBe(400);
      expect(got.code).toBe("invalid_input");
    });
  }
  test("the sixth quick request is a 429 with the shared body", async () => {
    const token = issueApiToken(makePerson("adult"));
    const statuses: number[] = [];
    for (let i = 0; i < PERSON_TURN_BUDGET.capacity + 1; i++) {
      const res = await new TestClient().request("/v1/chat/completions", { method: "POST", body: { messages: [] }, headers: { authorization: `Bearer ${token}` } });
      statuses.push(res.status);
      if (res.status === 429) expect(await res.json()).toEqual({ error: { message: "Too many requests too quickly.", code: "turn_rate_limited" } });
    }
    expect(statuses.slice(0, PERSON_TURN_BUDGET.capacity).every((s) => s === 400)).toBe(true);
    expect(statuses[PERSON_TURN_BUDGET.capacity]).toBe(429);
  });
});

describe("the Wyoming satellite keeps its refuse results", () => {
  class Client {
    private framer = new WyomingFramer();
    readonly received: WyomingMessage[] = [];
    private socket!: Bun.Socket;
    async connect(port: number): Promise<void> {
      this.socket = await Bun.connect({
        hostname: "127.0.0.1", port,
        socket: { data: (_s, chunk) => { this.framer.push(chunk); let m = this.framer.next(); while (m) { this.received.push(m); m = this.framer.next(); } }, close() {}, error() {} },
      });
    }
    send(msg: WyomingMessage): void { this.socket.write(encodeWyomingMessage(msg)); }
    async wait(count: number): Promise<WyomingMessage[]> {
      const end = Date.now() + 3000;
      while (this.received.length < count && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
      return this.received;
    }
    end(): void { this.socket.end(); }
  }
  async function refusal(role: Role, data: Record<string, unknown>, drain = false): Promise<string | undefined> {
    const id = makePerson(role);
    const token = issueApiToken(id);
    if (drain) for (let i = 0; i < PERSON_TURN_BUDGET.capacity; i++) personWithinTurnBudget(id);
    server = startWyomingServer(0, { hostname: "127.0.0.1" });
    const client = new Client();
    await client.connect(server.port);
    client.send({ type: "authenticate", data: { token } });
    client.send({ type: "transcript", data });
    const all = await client.wait(1);
    client.end();
    server.stop();
    server = undefined;
    const last = all.at(-1);
    return last?.type === "not-handled" ? String((last.data as { text?: string } | undefined)?.text) : undefined;
  }
  for (const role of ROLES) {
    if (!MAY_BE_TEMPORARY[role]) {
      test(`${role}: a temporary transcript is not handled with the plain line`, async () => {
        expect(await refusal(role, { text: "hi", temporary: true })).toBe(NOT_AVAILABLE_HERE);
      });
    }
    test(`${role}: a transcript past the budget is not handled with the short line`, async () => {
      expect(await refusal(role, { text: "hi" }, true)).toBe("too many requests too quickly");
    });
  }
});

describe("POST /api/runtime-skills/try keeps its refuse results", () => {
  async function signedIn(role: Role): Promise<TestClient> {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    if (role === "owner") return owner;
    const made = (await (await owner.post("/api/people", { displayName: "Nova", role })).json()) as { id?: string };
    if (!made.id) throw new Error(`could not make a ${role}`);
    const client = new TestClient();
    await client.post("/api/auth/select", { personId: made.id });
    return client;
  }
  const body = { name: "Plain", when_to_use: "When someone asks for a plain answer", instructions: "Answer in one line.", message: "hi" };
  for (const role of ["teen", "child"] as const) {
    test(`${role}: refused 403 before any budget is spent`, async () => {
      const client = await signedIn(role);
      const res = await client.post("/api/runtime-skills/try", body);
      expect(res.status).toBe(403);
    });
  }
  test("an adult past the budget gets the 429 and the plain line", async () => {
    const client = await signedIn("owner");
    const me = (await (await client.get("/api/auth/me")).json()) as { id?: string; person?: { id: string } };
    const id = me.id ?? me.person?.id ?? "";
    for (let i = 0; i < PERSON_TURN_BUDGET.capacity; i++) personWithinTurnBudget(id);
    const res = await client.post("/api/runtime-skills/try", body);
    expect(res.status).toBe(429);
    expect(JSON.stringify(await res.json())).toContain("That is a lot of messages at once. Wait a few seconds and send it again.");
  });
});

describe("one gate, no second copy", () => {
  const root = join(import.meta.dir, "..", "src");
  const read = (rel: string) => readFileSync(join(root, rel), "utf8");
  for (const rel of ["routes/turn.ts", "routes/openai.ts", "lib/wyomingServer.ts", "routes/runtimeSkills.ts"]) {
    test(`${rel} takes the rate budget and the temporary rule from lib/turnGate.ts only`, () => {
      const src = read(rel);
      expect(src).toContain("@/lib/turnGate");
      expect(src).not.toMatch(/\bpersonWithinTurnBudget\b/);
      expect(src).not.toMatch(/\bcanHaveTemporaryChat\b/);
    });
  }
});
