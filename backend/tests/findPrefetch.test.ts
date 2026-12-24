import { afterEach, describe, expect, test } from "bun:test";
import { __clearFindPrefetchForTests, __findPrefetchCountForTests, dropFindPrefetch, heldFindPrefetch, startFindPrefetch } from "@/lib/companionRig/findPrefetch";

const bytes = new Uint8Array([1, 2, 3]), other = new Uint8Array([1, 2, 4]);
afterEach(() => __clearFindPrefetchForTests());

describe("findPrefetch", () => {
  test("a held lookup is returned only for the same companion and the exact same bytes", async () => {
    startFindPrefetch("c1", bytes, async () => "answer");
    expect(await heldFindPrefetch<string>("c1", bytes)).toBe("answer");
    expect(heldFindPrefetch("c1", other)).toBeNull();
    expect(heldFindPrefetch("c2", bytes)).toBeNull();
  });
  test("a second start for the same bytes does not run the lookup again", async () => {
    let runs = 0;
    startFindPrefetch("c1", bytes, async () => { runs += 1; return 1; });
    startFindPrefetch("c1", bytes, async () => { runs += 1; return 2; });
    expect(runs).toBe(1);
  });
  test("a failed lookup is not kept: the reader makes a fresh one", async () => {
    startFindPrefetch("c1", bytes, async () => { throw new Error("down"); });
    await new Promise((r) => setTimeout(r, 0));
    expect(heldFindPrefetch("c1", bytes)).toBeNull();
    expect(__findPrefetchCountForTests()).toBe(0);
  });
  test("dropping it stops the lookup and removes the answer", async () => {
    let aborted = false;
    startFindPrefetch("c1", bytes, (signal) => new Promise<string>((resolve) => { signal.addEventListener("abort", () => { aborted = true; resolve("late"); }); }));
    dropFindPrefetch("c1", bytes);
    expect(aborted).toBe(true);
    expect(heldFindPrefetch("c1", bytes)).toBeNull();
  });
});
