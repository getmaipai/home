// PERCEPT-54 as a tool the model calls: asked about itself, the model calls `self_knowledge` and gets back facts from Home's pages and live
// settings, by role. The hub is a real process; the model is the spec's stub llama server, scripted to call the tool when it is offered and the
// person asks about itself. What the tool returned is read from what the hub then sent the model.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { FakeStack } from "./fakeStack";
import { HomeProcess, type Session } from "./homeProcess";

let home: HomeProcess;
let stub: FakeStack;
let owner: Session;
let child: Session;
const CANARY = "CANARY-54-pineapple";
const set = async (key: string, value: unknown) => expect((await owner.put("/api/settings", { scope: "household", key, value })).status).toBe(200);

beforeAll(async () => {
  stub = new FakeStack(
    () => "Here is what I know.",
    () => undefined,
    (request) => {
      const names = (request?.tools ?? []).map((t: any) => t.function?.name);
      const whole = String([...(request?.messages ?? [])].reverse().find((m: any) => m.role === "user")?.content ?? "");
      const user = whole.slice(whole.lastIndexOf("The person's words") >= 0 ? whole.lastIndexOf("The person's words") : Math.max(0, whole.length - 200));   // only this turn's words, not earlier turns kept in the context
      const asked = /languages|speak/i.test(user) ? "languages" : /what can you do/i.test(user) ? "abilities" : /set up/i.test(user) ? "setup" : null;
      const done = (request?.messages ?? []).some((m: any) => m.role === "tool") || /self_knowledge/.test(JSON.stringify(request?.messages ?? "").slice(-3000));
      return names.includes("self_knowledge") && asked && !done ? [{ id: "call-1", type: "function", function: { name: "self_knowledge", arguments: JSON.stringify({ topic: asked }) } }] : undefined;
    },
  );
  home = await HomeProcess.boot();
  owner = home.session();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const ownerId = ((await (await owner.get("/api/people")).json()) as Array<{ id: string; role?: string }>).find((p) => p.role === "owner")!.id;
  const made = await owner.post("/api/people", { displayName: "Rivet", role: "child" });
  expect(made.status, await made.clone().text()).toBe(201);
  await set("engines.stack.url", stub.url);
  child = home.session();
  expect((await child.post("/api/auth/select", { personId: ((await made.json()) as { id: string }).id })).status).toBe(200);
  const planted = await owner.post("/api/memory", { text: `My locker code is ${CANARY}.`, category: "fact", tier: "durable", scope: "person", person: ownerId, importance: 0.9 });
  expect(planted.status, await planted.clone().text()).toBeLessThan(300);
}, 180_000);

afterAll(async () => { await stub?.stop(); await home?.destroy(); });

/** What the tool handed back to the model on this turn: the text after the tool's name in the next request the hub sent. */
async function toolAnswer(who: Session, text: string): Promise<{ called: boolean; result: string; body: string }> {
  const before = stub.requests().length;
  const res = await who.post("/api/turn", { surface: "chat", text });
  expect(res.status, await res.clone().text()).toBe(200);
  const body = await res.text();
  const sent = stub.requests().slice(before).map((r: any) => JSON.stringify(r.messages ?? ""));
  const withResult = sent.filter((m) => /self_knowledge/.test(m) && /reply/.test(m));
  const last = withResult.at(-1) ?? "";
  return { called: last !== "", result: last.slice(last.indexOf("self_knowledge")), body };
}

test("the model calls the tool and the answer follows the household's language", async () => {
  await set("household.locale", "es");
  const es = await toolAnswer(owner, "What languages do you speak?");
  expect(es.called, "the model never got a result from self_knowledge").toBe(true);
  expect(es.result).toContain("Spanish");
  await set("household.locale", "en-US");
  const en = await toolAnswer(owner, "What languages do you speak?");
  expect(en.result).toContain("English (United States)");
  expect(en.result).not.toContain("The household's language is Spanish");
}, 180_000);

test("the setup answer follows a switch, and a child is not offered the tool and no other person's memory reaches the model", async () => {
  await set("care.enabled", false);
  const offAns = await toolAnswer(owner, "How are you set up?");
  expect(offAns.result, offAns.result.slice(0, 1800)).toContain("Care alerts: off");
  await set("care.enabled", true);
  expect((await toolAnswer(owner, "How are you set up?")).result).toContain("Care alerts: on");
  // A child's turn is never offered the tool: the child's own answer comes from the facts Home puts in the prompt (the G10 gate), by role.
  const before = stub.requests().length;
  const kid = await child.post("/api/turn", { surface: "chat", text: "What languages do you speak?" });
  expect(kid.status, await kid.clone().text()).toBe(200);
  const kidRequests = stub.requests().slice(before) as Array<{ tools?: Array<{ function?: { name?: string } }>; messages?: unknown }>;
  expect(kidRequests.length).toBeGreaterThan(0);
  expect(kidRequests.some((r) => (r.tools ?? []).some((t) => t.function?.name === "self_knowledge")), "a child was offered the self_knowledge tool").toBe(false);
  expect(JSON.stringify(kidRequests)).not.toContain(CANARY);
}, 180_000);
