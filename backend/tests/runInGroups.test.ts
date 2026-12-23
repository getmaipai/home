import { expect, test } from "bun:test";
import { runInGroups } from "@/lib/runInGroups";

test("neighboring reads run together, writes run alone, results keep the order, one failure stays its own", async () => {
  const log: string[] = [];
  let active = 0;
  let most = 0;
  const run = async (name: string) => {
    active += 1; most = Math.max(most, active); log.push(`start ${name}`);
    await new Promise((r) => setTimeout(r, name === "r1" ? 30 : 5));
    active -= 1; log.push(`end ${name}`);
    if (name === "r2") throw new Error("boom");
    return name.toUpperCase();
  };
  const out = await runInGroups(["r1", "r2", "w1", "r3"], (n) => n.startsWith("r"), run);
  expect(out.map((o) => (o.status === "fulfilled" ? o.value : "failed"))).toEqual(["R1", "failed", "W1", "R3"]);
  expect(most).toBe(2);
  expect(log.indexOf("start w1")).toBeGreaterThan(log.indexOf("end r1"));
  expect(log.indexOf("start r3")).toBeGreaterThan(log.indexOf("end w1"));
  expect(await runInGroups([], () => true, run)).toEqual([]);
});

test("a cap limits how many neighboring reads run at once, order kept", async () => {
  let active = 0;
  let most = 0;
  const out = await runInGroups([1, 2, 3, 4, 5], () => true, async (n) => {
    active += 1; most = Math.max(most, active);
    await new Promise((r) => setTimeout(r, 10 - n));
    active -= 1;
    return n;
  }, 2);
  expect(most).toBe(2);
  expect(out.map((o) => (o.status === "fulfilled" ? o.value : 0))).toEqual([1, 2, 3, 4, 5]);
});
