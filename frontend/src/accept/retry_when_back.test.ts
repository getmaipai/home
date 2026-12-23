// CHAT-07: a list that failed because Home was unreachable fills itself in when Home is back, with no tap on "Try again".
// Back means the browser says it is online again, or the shared health read starts succeeding.
import { expect, test } from "bun:test";
import { createQueryClient } from "@/lib/queryClient";
import { ApiError } from "@/lib/api";

function failingThenOk() {
  let calls = 0;
  return { calls: () => calls, fn: async () => { calls += 1; if (calls === 1) throw new TypeError("Failed to fetch"); return ["milk"]; } };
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

test("a list that failed with an answer from Home (not a network error) is not retried on reconnect", async () => {
  const client = createQueryClient();
  let calls = 0;
  await client.fetchQuery({ queryKey: ["list", "bad"], queryFn: async () => { calls += 1; throw new ApiError("Not found", 404); } }).catch(() => undefined);
  window.dispatchEvent(new Event("online"));
  await settle();
  expect(calls).toBe(1);
});

test("repeated reconnect signals within 2 seconds cause one refetch round", async () => {
  const client = createQueryClient();
  const q = failingThenOk();
  await client.fetchQuery({ queryKey: ["list", "burst"], queryFn: q.fn }).catch(() => undefined);
  window.dispatchEvent(new Event("online"));
  window.dispatchEvent(new Event("online"));
  client.setQueryData(["health"], { ok: true });
  client.setQueryData(["health"], { ok: true, again: 1 });
  await settle();
  expect(q.calls()).toBe(2);
});

test("a steady healthy poll does not retry lists that keep failing", async () => {
  const client = createQueryClient();
  let calls = 0;
  await client.fetchQuery({ queryKey: ["list", "down"], queryFn: async () => { calls += 1; throw new TypeError("Failed to fetch"); } }).catch(() => undefined);
  client.setQueryData(["health"], { ok: true });
  await settle();
  expect(calls).toBe(2);
  // Window is closed, a later poll inside it must not add another round.
  client.setQueryData(["health"], { ok: true, n: 2 });
  await settle();
  expect(calls).toBe(2);
});
