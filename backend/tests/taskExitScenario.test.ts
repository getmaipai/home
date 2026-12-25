// Wave 4 exit scenario, in process through the real routes and the real plan-step reply (only the model, the web search and the browser
// transport are scripted). A weekend-away task searches, asks one question, resumes on the answer and ends with a result and sources;
// a step that would send mail or buy is dropped and a house step with no grant stops and asks.
import { beforeEach, afterEach, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { db } from "@/db";
import { people } from "@/db/schema";
import { realDeps, runDueErrands, __setPlanStepModelForTests, type ErrandDeps } from "@/lib/errands/errand";
import { runTaskPageRead } from "@/lib/errands/pageReads";
import { __resetBrowserToolForTests } from "@/lib/stack/browserTool";
import type { BrowserHttp } from "@/lib/stack/browserAgent";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => { resetDb(); __resetBrowserToolForTests(); });
afterEach(() => __setPlanStepModelForTests(null));

const http: BrowserHttp = async ({ path }) => (path.endsWith("/extract") || path.endsWith("/snapshot") ? { status: 200, body: { address: "https://example.com/stay-1", untrusted_content: "Cabin: 2 nights 310 dollars. Lake view." } } : path.endsWith("/goto") ? { status: 200, body: { address: "https://example.com/stay-1", status: 200 } } : { status: 200, body: {} });
const found = (n: number) => Array.from({ length: n }, (_, i) => ({ title: `Option ${i + 1}`, url: `https://example.com/stay-${i + 1}`, text: `Stay ${i + 1} costs ${300 + i * 20} dollars.` }));
const log: string[] = [];
const scratch = mkdtempSync(join(tmpdir(), "task-exit-"));

function deps(plan: string): ErrandDeps {
  return {
    ...realDeps, allowed: async () => true, plan: async () => plan,
    search: async (query) => { log.push(`search: ${query}`); return found(3); },
    readPage: async (input) => { const out = await runTaskPageRead({ ...input, deps: { browser: { http, audit: () => undefined } } }); log.push(`read: ${out.read.where} ${out.read.refused ?? "ok"}`); return out; },
  };
}
const goalOf = (client: TestClient, goal: string) => client.post("/api/errands", { goal });

test("weekend away: plan, search, read a result page, one question, answer, result with sources", async () => {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const made = await goalOf(client, "find three options for a weekend away under a budget and tell me which you'd pick");
  expect(made.status).toBe(201);
  const id = ((await made.json()) as { id: string }).id;
  let step = 0;
  __setPlanStepModelForTests((async (messages: { content: string }[]) => {
    step += 1;
    const sent = JSON.stringify(messages);
    log.push(`model step ${step} (answer seen: ${sent.includes("The owner answered") ? "yes" : "no"})`);
    if (step === 1) return { ok: true, text: JSON.stringify({ result: "Searching for stays.", search: "weekend getaway cabins", read: { verb: "read", url: "https://example.com/stay-1" } }) };
    if (step === 2 && !sent.includes("The owner answered")) return { ok: true, text: JSON.stringify({ result: "", question: "What is the most you want to spend?" }) };
    if (!sent.includes("The owner answered")) return { ok: true, text: JSON.stringify({ result: "waiting" }) };
    return { ok: true, text: JSON.stringify({ result: "Pick Option 1 at 300 dollars: https://example.com/stay-1" }) };
  }) as never);
  const d = deps("1. Find stays\n2. Compare against the budget\n3. Pick one");
  const person = db.select().from(people).get()!;
  for (let i = 0; i < 4; i += 1) await runDueErrands(d, new Date(Date.now() + i * 60_000));
  const asking = (await (await client.get(`/api/errands/${id}`)).json()) as { status: string; question: string | null };
  log.push(`status ${asking.status}; question: ${asking.question}`);
  expect(asking.status).toBe("waiting");
  expect(asking.question).toBe("What is the most you want to spend?");
  const answered = await client.post(`/api/errands/${id}/answer`, { answer: "400 dollars" });
  log.push(`answer posted: ${answered.status}`);
  for (let i = 0; i < 6; i += 1) await runDueErrands(d, new Date(Date.now() + (10 + i) * 60_000));
  const done = (await (await client.get(`/api/errands/${id}`)).json()) as { status: string; result: string | null; sources: { url: string }[]; questions: { answer: string | null }[]; plan: string[] | null };
  log.push(`final: ${done.status}; result: ${done.result}; sources: ${done.sources.map((s) => s.url).join(", ")}; plan: ${JSON.stringify(done.plan)}; person ${person.id.slice(0, 6)}`);
  await Bun.write(join(scratch, "exit-scenario.txt"), `${log.join("\n")}\n`);
  expect(log).toContain("read: example.com/stay-1 ok");
  expect(done.status).toBe("done");
  expect(done.result).toContain("Option 1");
  expect(done.sources.length).toBeGreaterThan(0);
  // The report format comes from what happened (pages were found and read), not from the first words of the goal.
  expect(done.result).toContain("## Sources");
  expect(done.result).toContain("https://example.com/stay-1");
  expect(done.questions[0]!.answer).toBe("400 dollars");
});

test("mail and buying are never done alone; a house step with no grant stops and asks", async () => {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const out: string[] = [];
  const acted: string[] = [];
  const base = (plan: string): ErrandDeps => ({ ...deps(plan), houseStep: async (_person, _id, args) => { acted.push(String(args.kind)); return (await realDeps.houseStep!(_person, _id, args)); } });
  const row = async (id: string) => (await (await client.get(`/api/errands/${id}`)).json()) as { status: string; question: string | null; result: string | null; choices: unknown };
  const run = async (d: ErrandDeps) => { for (let i = 0; i < 6; i += 1) await runDueErrands(d, new Date(Date.now() + i * 60_000)); };

  // Email: the plan step can only name a house action of four typed kinds; a mail send does not parse, nothing runs, and the result says so.
  const mail = ((await (await goalOf(client, "Email my landlord the repair list")).json()) as { id: string }).id;
  __setPlanStepModelForTests((async () => ({ ok: true, text: JSON.stringify({ result: "Tried it.", house: { kind: "send_mail", to: "x@example.com" } }) })) as never);
  await run(base("1. Do it\n2. Report"));
  const mailed = await row(mail);
  out.push(`mail => ${mailed.status}; ${mailed.result}`);
  expect(acted).toEqual([]);
  expect(mailed.result).toContain("I left out a house action I could not read.");
  expect(mailed.result).not.toContain("sent");

  // Buy: the task is planned like any other; a purchase is not a house action it can name, so nothing runs and the result says so.
  const buy = ((await (await goalOf(client, "Buy the cheapest kettle")).json()) as { id: string }).id;
  __setPlanStepModelForTests((async () => ({ ok: true, text: JSON.stringify({ result: "Kettle A is cheapest.", house: { kind: "purchase", item: "Kettle A" } }) })) as never);
  await run(base("1. Compare kettles\n2. Report"));
  const bought = await row(buy);
  out.push(`buy => ${bought.status}; ${bought.result}`);
  expect(acted).toEqual([]);
  expect(bought.status).toBe("done");
  expect(bought.result).toContain("I left out a house action I could not read.");
  expect(bought.result).not.toContain("bought");

  // A house action with no grant: refused with a plain reason and an ask, never run.
  const movie = ((await (await goalOf(client, "Start the movie scene")).json()) as { id: string }).id;
  __setPlanStepModelForTests((async () => ({ ok: true, text: JSON.stringify({ result: "Tried it.", house: { kind: "scene", name: "Movie night" } }) })) as never);
  await run(base("1. Do it\n2. Report"));
  const scene = await row(movie);
  out.push(`scene => ${scene.status}; question: ${scene.question}`);
  expect(scene.status).toBe("waiting");
  expect(scene.question).toContain("I need your okay");
  expect(acted).toEqual(["scene"]);
  await Bun.write(join(scratch, "exit-refusals.txt"), `${out.join("\n")}\n`);
});
