import { afterEach, expect, test } from "bun:test";
import { runCanary } from "./settingsCanary";

let server: ReturnType<typeof Bun.serve> | undefined;
afterEach(() => server?.stop(true));
// An engine stand-in. `honors` false drops sampling the way the hub gateway did (every request answered with the pin's sampling).
function engine(honors: boolean, fixed = false) {
  let n = 0;
  server = Bun.serve({ port: 0, async fetch(req) {
    const b = (await req.json()) as { top_k?: number; temperature?: number };
    const greedy = fixed || (honors ? b.top_k === 1 : false);
    const text = greedy ? "The lighthouse stands alone." : `Random sentence ${n++} ${Math.random()}`;
    return Response.json({ choices: [{ message: { content: text } }] });
  } });
  return `http://127.0.0.1:${server.port}/v1`;
}

test("passes when the engine honors top_k 1 and temperature 2", async () => {
  expect((await runCanary({ url: engine(true), model: "chat", headers: {} })).ok).toBe(true);
});
test("fails when top_k is dropped (every request sampled)", async () => {
  const r = await runCanary({ url: engine(false), model: "chat", headers: {} });
  expect(r.ok).toBe(false); expect(r.topK1Identical).toBe(false);
});
test("fails when temperature is dropped (every request greedy)", async () => {
  const r = await runCanary({ url: engine(true, true), model: "chat", headers: {} });
  expect(r.ok).toBe(false); expect(r.hotVaries).toBe(false);
});
test("an unreachable engine is a failure, never a pass", async () => {
  const r = await runCanary({ url: "http://127.0.0.1:1/v1", model: "chat", headers: {} });
  expect(r.ok).toBe(false); expect(r.detail).toContain("could not run");
});

test("pinned mode passes when client sampling is dropped and fails when it reaches the engine", async () => {
  expect((await runCanary({ url: engine(false), model: "chat", headers: {}, expect: "pinned" })).ok).toBe(true);
  expect((await runCanary({ url: engine(true), model: "chat", headers: {}, expect: "pinned" })).ok).toBe(false);
});
