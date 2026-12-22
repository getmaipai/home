// CHAT-07: a list that failed because Home was unreachable fills itself in when Home is back, with no tap on "Try again".
// Back means the browser says it is online again, or the shared health read starts succeeding.
import { expect, test } from "bun:test";
import { createQueryClient } from "@/lib/queryClient";

function failingThenOk() {
  let calls = 0;
  return { calls: () => calls, fn: async () => { calls += 1; if (calls === 1) throw new Error("Home is unreachable"); return ["milk"]; } };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test("an errored list refetches when the browser comes back online", async () => {
  const client = createQueryClient();
  const q = failingThenOk();
  await client.fetchQuery({ queryKey: ["list", "shopping"], queryFn: q.fn }).catch(() => undefined);
  const observer = client.getQueryCache().find({ queryKey: ["list", "shopping"] })!;
  expect(observer.state.status).toBe("error");
  window.dispatchEvent(new Event("online"));
  await settle();
  expect(q.calls()).toBe(2);
  expect(client.getQueryData<string[]>(["list", "shopping"])).toEqual(["milk"]);
});

test("an errored list refetches when the health read starts succeeding again", async () => {
  const client = createQueryClient();
  const q = failingThenOk();
  await client.fetchQuery({ queryKey: ["list", "chores"], queryFn: q.fn }).catch(() => undefined);
  client.setQueryData(["health"], { ok: true });
  await settle();
  expect(q.calls()).toBe(2);
  expect(client.getQueryData<string[]>(["list", "chores"])).toEqual(["milk"]);
});

test("a list that is not in error is left alone when Home comes back", async () => {
  const client = createQueryClient();
  let calls = 0;
  await client.fetchQuery({ queryKey: ["list", "fine"], queryFn: async () => { calls += 1; return [1]; } });
  window.dispatchEvent(new Event("online"));
  client.setQueryData(["health"], { ok: true });
  await settle();
  expect(calls).toBe(1);
});
