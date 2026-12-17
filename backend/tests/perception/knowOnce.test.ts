// PERCEPT-18: know it once. Unchanged picture first, then recall by fingerprint, and only then the costly checks.
import { beforeEach, expect, test } from "bun:test";
import { __resetKnowOnceForTests, KNOW_ONCE_TTL_MS, knowOnce, type KnowOnceDeps } from "@/lib/perception/knowOnce";

const bytes = (n: number) => new Uint8Array([0xff, 0xd8, n, 0xff, 0xd9]);
let calls: string[] = [];
let known: string | null = null;
const deps: KnowOnceDeps<string> = {
  fingerprint: async () => { calls.push("fingerprint"); return Float32Array.from([1, 0]); },
  recall: async () => { calls.push("recall"); return known; },
  costly: async () => { calls.push("costly"); return "a kettle"; },
};
beforeEach(() => { __resetKnowOnceForTests(); calls = []; known = null; });

test("the same picture twice makes zero Stack calls the second time", async () => {
  expect(await knowOnce("cam", bytes(1), deps, 1000)).toEqual({ answer: "a kettle", from: "costly" });
  calls = [];
  expect(await knowOnce("cam", bytes(1), deps, 2000)).toEqual({ answer: "a kettle", from: "unchanged" });
  expect(calls).toEqual([]);
});

test("a changed picture of a remembered thing is recalled without the costly checks", async () => {
  known = "my kettle";
  expect(await knowOnce("cam", bytes(2), deps, 1000)).toEqual({ answer: "my kettle", from: "recall" });
  expect(calls).toEqual(["fingerprint", "recall"]);
});

test("another source, an old answer or a failed fingerprint does the work again", async () => {
  await knowOnce("cam", bytes(1), deps, 1000);
  calls = [];
  expect((await knowOnce("other", bytes(1), deps, 2000)).from).toBe("costly");
  expect((await knowOnce("cam", bytes(1), deps, 1000 + KNOW_ONCE_TTL_MS + 1)).from).toBe("costly");
  calls = [];
  const broken = { ...deps, fingerprint: async () => { throw new Error("no model"); } };
  expect((await knowOnce("cam", bytes(3), broken, 5000)).from).toBe("costly");
  expect(calls).toEqual(["costly"]);
});

test("a failed costly check is not remembered", async () => {
  const broken = { ...deps, costly: async () => { throw new Error("down"); } };
  await expect(knowOnce("cam", bytes(4), broken, 1000)).rejects.toThrow("down");
  expect((await knowOnce("cam", bytes(4), deps, 1001)).from).toBe("costly");
});
