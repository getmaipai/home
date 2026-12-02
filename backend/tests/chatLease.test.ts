import { afterEach, describe, expect, test } from "bun:test";
import { __resetFeatureLevelsForTests } from "../src/lib/featureLevels";
import { createChatLease, DEFAULT_LEASE, LEASE_GRACE_MS } from "../src/lib/chatLease";
import { setChatTurnObserver, trackChatLease, admit, type QueueJob, type TierState } from "../src/lib/jobs/householdQueue";

const owner = { id: "owner", role: "owner" } as const;
const child = { id: "kid", role: "child" } as const;
const teen = { id: "teen", role: "teen" } as const;

function rig(over: { ready?: boolean; failBig?: boolean; window?: boolean; failReturns?: number; bigUp?: { value: boolean } } = {}) {
  let returnFailures = over.failReturns ?? 0;
  let clock = 1_000_000;
  const calls: string[] = [];
  const lease = createChatLease({
    now: () => clock,
    ready: async () => over.ready ?? true,
    windowOpen: () => over.window === true,
    ...(over.bigUp ? { bigIsUp: async () => over.bigUp!.value } : {}),
    swapToBig: async () => { calls.push("big"); if (over.failBig) throw new Error("post-load check failed"); },
    swapToStandard: async () => { calls.push("standard"); if (returnFailures > 0) { returnFailures -= 1; throw new Error("stack unreachable"); } },
  });
  return { lease, calls, advance: (ms: number) => { clock += ms; } };
}

describe("a pin on chat (PIN-SAFETY-01)", () => {
  afterEach(() => __resetFeatureLevelsForTests());
  test("Max waits for an admin while chat is pinned at another level, and swaps nothing", async () => {
    __resetFeatureLevelsForTests({ chat: "reduced" });
    const { lease, calls } = rig();
    expect(await lease.acquire(owner)).toEqual({ ok: false, refusal: "pinned" });
    expect(calls).toEqual([]);
    __resetFeatureLevelsForTests({ chat: "standard" });
    expect(await lease.acquire(owner)).toEqual({ ok: false, refusal: "pinned" });
    __resetFeatureLevelsForTests();
    expect(await lease.acquire(owner)).toEqual({ ok: true, state: "held" });
  });
});

describe("Max chat lease", () => {
  test("an admin takes it, the swap runs once, and generators are held", async () => {
    const { lease, calls } = rig();
    expect(lease.holdsGenerators()).toBe(false);
    expect(await lease.acquire(owner)).toEqual({ ok: true, state: "held" });
    expect(calls).toEqual(["big"]);
    expect(lease.holdsGenerators()).toBe(true);
    expect(await lease.acquire(owner)).toEqual({ ok: true, state: "held" });
    expect(calls).toEqual(["big"]);
  });

  test("a child and a teen never hold Max chat, and nothing is swapped", async () => {
    const { lease, calls } = rig();
    expect(await lease.acquire(child)).toEqual({ ok: false, refusal: "not_a_holder" });
    expect(await lease.acquire(teen)).toEqual({ ok: false, refusal: "not_a_holder" });
    expect(calls).toEqual([]);
    expect(lease.snapshot().state).toBe("off");
  });

  test("an unready machine is refused before any swap", async () => {
    const { lease, calls } = rig({ ready: false });
    expect(await lease.acquire(owner)).toEqual({ ok: false, refusal: "not_ready" });
    expect(calls).toEqual([]);
  });

  test("a failed swap leaves the lease off and generators free", async () => {
    const { lease } = rig({ failBig: true });
    expect(await lease.acquire(owner)).toEqual({ ok: false, refusal: "swap_failed" });
    expect(lease.snapshot().state).toBe("off");
    expect(lease.holdsGenerators()).toBe(false);
  });

  test("a failed swap back is retried on the next ticks and blocks a new lease meanwhile", async () => {
    const { lease, calls, advance } = rig({ failReturns: 1 });
    await lease.acquire(owner);
    advance(DEFAULT_LEASE.idleMs);
    expect(await lease.tick()).toBe(true);
    expect(lease.holdsGenerators()).toBe(false);
    expect(await lease.acquire(owner)).toEqual({ ok: false, refusal: "stack_busy" });
    await lease.tick();
    expect(calls).toEqual(["big", "standard", "standard"]);
    expect(await lease.acquire(owner)).toEqual({ ok: true, state: "held" });
  });

  test("a Max window that is open blocks the lease until it ends", async () => {
    const { lease, calls } = rig({ window: true });
    expect(await lease.acquire(owner)).toEqual({ ok: false, refusal: "max_window" });
    expect(calls).toEqual([]);
  });

  test("a chat turn between observer start and release keeps the lease through the idle timer", async () => {
    const { lease, advance } = rig();
    await lease.acquire(owner);
    setChatTurnObserver({ started: () => lease.requestStarted(), ended: () => lease.requestEnded() });
    try {
      const turn = trackChatLease("owner", { release: () => undefined });
      advance(DEFAULT_LEASE.idleMs * 2);
      expect(await lease.tick()).toBe(false);
      expect(lease.snapshot().inFlight).toBe(1);
      turn.release();
      expect(lease.snapshot().inFlight).toBe(0);
    } finally { setChatTurnObserver(null); }
  });

  test("a second person is told the Stack is busy while the lease is held", async () => {
    const { lease } = rig();
    await lease.acquire(owner);
    expect(await lease.acquire({ id: "other", role: "admin" })).toEqual({ ok: false, refusal: "stack_busy" });
  });

  test("idle release after the grace, counted from the last token", async () => {
    const { lease, calls, advance } = rig();
    await lease.acquire(owner);
    advance(DEFAULT_LEASE.idleMs - 1000);
    lease.noteToken();
    advance(DEFAULT_LEASE.idleMs - 1000);
    expect(await lease.tick()).toBe(false);
    expect(lease.snapshot().releasesInSeconds).toBe(1);
    advance(1000);
    expect(await lease.tick()).toBe(true);
    expect(calls).toEqual(["big", "standard"]);
    expect(lease.snapshot().state).toBe("off");
    expect(lease.holdsGenerators()).toBe(false);
  });

  test("the lease is handed back 3 minutes after the answer finishes (fake clock)", async () => {
    const { lease, calls, advance } = rig();
    expect(LEASE_GRACE_MS).toBe(3 * 60_000);
    expect(DEFAULT_LEASE.idleMs).toBe(LEASE_GRACE_MS);
    await lease.acquire(owner);
    lease.requestStarted();
    advance(10 * 60_000);
    expect(await lease.tick()).toBe(false);
    lease.requestEnded();
    advance(LEASE_GRACE_MS - 1000);
    expect(await lease.tick()).toBe(false);
    advance(1000);
    expect(await lease.tick()).toBe(true);
    expect(calls).toEqual(["big", "standard"]);
  });

  test("a lease nobody uses ends after the same grace", async () => {
    const { lease, calls, advance } = rig();
    await lease.acquire(owner);
    advance(LEASE_GRACE_MS);
    expect(await lease.tick()).toBe(true);
    expect(calls).toEqual(["big", "standard"]);
  });

  test("a request in flight keeps the lease however long the timer says", async () => {
    const { lease, calls, advance } = rig();
    await lease.acquire(owner);
    lease.requestStarted();
    advance(DEFAULT_LEASE.idleMs * 3);
    expect(await lease.tick()).toBe(false);
    expect(lease.snapshot().releasesInSeconds).toBeNull();
    lease.requestEnded();
    expect(await lease.tick()).toBe(false);
    advance(DEFAULT_LEASE.idleMs);
    expect(await lease.tick()).toBe(true);
    expect(calls).toEqual(["big", "standard"]);
  });

  test("a pinned lease lasts 4 hours of quiet, and only an admin can pin", async () => {
    const { lease, advance } = rig();
    await lease.acquire(owner, { pinned: true });
    expect(lease.snapshot().pinned).toBe(true);
    advance(DEFAULT_LEASE.idleMs * 2);
    expect(await lease.tick()).toBe(false);
    advance(DEFAULT_LEASE.pinCapMs);
    expect(await lease.tick()).toBe(true);
  });

  test("a watchdog eviction drops the lease so generators are not held", async () => {
    const { lease } = rig();
    await lease.acquire(owner);
    lease.evicted();
    expect(lease.snapshot().state).toBe("off");
    expect(lease.holdsGenerators()).toBe(false);
  });
});

describe("max_chat admission hold", () => {
  const now = 1_000_000;
  const job = (id: string, tier: QueueJob["tier"], jobClass: QueueJob["jobClass"] = "video"): QueueJob => ({
    id, personId: id, jobClass, createdAt: now - 1000, state: "queued", tier, requeues: 0, estimateSeconds: null, position: 0, riseReason: null,
  } as unknown as QueueJob);
  const base: TierState = { windowOpenFor: null, startedSinceMax: [], lastMaxPersonId: null };

  test("Boost and Max wait with max_chat; Standard still starts", () => {
    const result = admit([job("b", "boost"), job("m", "max"), job("s", "standard", "picture")], now, { ...base, chatLeaseHeld: true });
    expect(result.start).toEqual(["s"]);
    expect(result.holds).toEqual({ b: "max_chat", m: "max_chat" });
  });

  test("without a lease nothing is held for chat", () => {
    expect(admit([job("b", "boost")], now, base).holds).toEqual({});
  });
});

describe("a held lease follows the Stack's real mode (coding Max answered by the 27B, 2026-11-23)", () => {
  test("when the Stack has left coding mode, the next take swaps to the big model again", async () => {
    const bigUp = { value: true };
    const { lease, calls } = rig({ bigUp });
    expect(await lease.acquire(owner, { category: "coding" })).toEqual({ ok: true, state: "held" });
    expect(await lease.acquire(owner, { category: "coding" })).toEqual({ ok: true, state: "held" });
    expect(calls).toEqual(["big"]);
    bigUp.value = false; // the Stack restarted, or something else put chat back
    expect(await lease.acquire(owner, { category: "coding" })).toEqual({ ok: true, state: "held" });
    expect(calls).toEqual(["big", "big"]);
  });

  test("when the swap back to the big model fails, the lease is off and the request is refused", async () => {
    const bigUp = { value: true };
    let fail = false;
    let clock = 1_000_000;
    const lease = createChatLease({
      now: () => clock, ready: async () => true, bigIsUp: async () => bigUp.value,
      swapToBig: async () => { if (fail) throw new Error("post-load check failed"); },
      swapToStandard: async () => {},
    });
    await lease.acquire(owner, { category: "coding" });
    bigUp.value = false; fail = true;
    expect(await lease.acquire(owner, { category: "coding" })).toEqual({ ok: false, refusal: "swap_failed" });
    expect(lease.snapshot().state).toBe("off");
  });

  test("a status read that throws is treated as still up (no swap storm)", async () => {
    const calls: string[] = [];
    const lease = createChatLease({
      now: () => 1, ready: async () => true, bigIsUp: async () => { throw new Error("stack unreachable"); },
      swapToBig: async () => { calls.push("big"); }, swapToStandard: async () => {},
    });
    await lease.acquire(owner, { category: "coding" });
    await lease.acquire(owner, { category: "coding" });
    expect(calls).toEqual(["big"]);
  });
});
