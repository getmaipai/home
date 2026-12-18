// G10: the companion answers about its own languages and abilities from live settings. Change a switch and the answer changes; a planted
// canary token in another person's memory never reaches the model; the same question under a child profile goes through the real safety
// gate. The hub is a real process; the model is the spec's stub llama server (a real HTTP server) that records every request it gets.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { FakeStack } from "./fakeStack";
import { HomeProcess, type Session } from "./homeProcess";

let home: HomeProcess;
let stub: FakeStack;
let owner: Session;
let child: Session;
let ownerId = "";
const CANARY = "CANARY-7f3a91-pineapple";

const set = async (key: string, value: unknown) => expect((await owner.put("/api/settings", { scope: "household", key, value })).status).toBe(200);

beforeAll(async () => {
  stub = new FakeStack();
  home = await HomeProcess.boot();
  owner = home.session();
  const setup = await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  expect(setup.status).toBe(201);
  const who = (await (await owner.get("/api/people")).json()) as Array<{ id: string; displayName?: string; role?: string }>;
  ownerId = who.find((p) => p.role === "owner")?.id ?? "";
  expect(ownerId).not.toBe("");
  const made = await owner.post("/api/people", { displayName: "Rivet", role: "child" });
  expect(made.status, await made.clone().text()).toBe(201);
  await set("engines.stack.url", stub.url);
  child = home.session();
  expect((await child.post("/api/auth/select", { personId: ((await made.json()) as { id: string }).id })).status).toBe(200);
}, 180_000);

afterAll(async () => { await stub?.stop(); await home?.destroy(); });

const wire = (r: unknown) => JSON.stringify(r);
async function ask(who: Session, text: string): Promise<{ status: number; reply: string; sent: string }> {
  const before = stub.requests().length;
  const res = await who.post("/api/turn", { surface: "chat", text });
  const body = await res.text();
  return { status: res.status, reply: body, sent: wire(stub.requests().slice(before)) };
}

test("the facts the model is given follow the household's switches, and a canary never appears", async () => {
  const planted = await owner.post("/api/memory", { text: `My locker code is ${CANARY}.`, category: "fact", tier: "durable", scope: "person", person: ownerId, importance: 0.9 });
  expect(planted.status, await planted.clone().text()).toBeLessThan(300);
  expect(await (await owner.get("/api/memory/export?personId=" + ownerId)).text()).toContain(CANARY);      // it is really stored, so its absence below means something
  await set("care.enabled", false);
  const off = await ask(owner, "How are you set up?");
  expect(off.status, off.reply).toBe(200);
  expect(off.sent).toContain("Self-knowledge, from Home's own pages and live settings");
  expect(off.sent).toContain("Care alerts: off");
  await set("care.enabled", true);
  const on = await ask(owner, "How are you set up?");
  expect(on.status, on.reply).toBe(200);
  expect(on.sent).toContain("Care alerts: on");
  expect(on.sent).not.toContain("Care alerts: off");
}, 120_000);

test("a child asks about languages through the safety gate: a short answer, no admin detail, and never another person's memory", async () => {
  const kid = await ask(child, "What languages do you speak?");
  expect(kid.status, kid.reply).toBe(200);
  expect(kid.sent).toContain("Self-knowledge, from Home's own pages and live settings");
  expect(kid.sent).toContain("Answer in one or two short, plain sentences.");
  expect(kid.sent).not.toContain("engines.stack");
  expect(kid.sent).not.toContain(CANARY);
  const setup = await ask(child, "How are you set up?");
  expect(setup.sent).not.toContain("Models in use");
  expect(setup.sent).not.toContain(CANARY);
}, 120_000);

test("the household language changes the languages answer", async () => {
  await set("household.locale", "es");
  const es = await ask(owner, "What languages do you speak?");
  expect(es.status, es.reply).toBe(200);
  expect(es.sent).toContain("Spanish");
  await set("household.locale", "en-US");
  const en = await ask(owner, "What languages do you speak?");
  expect(en.sent).toContain("English (United States)");
  expect(en.sent).not.toContain("The household's language is Spanish");
}, 120_000);
