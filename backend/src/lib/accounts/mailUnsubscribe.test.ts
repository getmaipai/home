// MAIL-ANALYZE-02: unsubscribe planning from List-Unsubscribe only. One-click (RFC 8058) and mailto are plan items
// that need approval; an in-body link is never used; scams get report-and-delete, never unsubscribe.
import { describe, expect, test } from "bun:test";
import { planHash } from "./mailPlan";
import { applyUnsubscribePlan, parseListUnsubscribe, planUnsubscribe, type UnsubscribeCandidate } from "./mailUnsubscribe";

const cand = (over: Partial<UnsubscribeCandidate> = {}): UnsubscribeCandidate => ({
  id: "m1", address: "news@shop.example.net", category: "promo",
  listUnsubscribe: "<https://shop.example.net/u/1>, <mailto:unsub@shop.example.net?subject=unsubscribe>",
  listUnsubscribePost: "List-Unsubscribe=One-Click", dkim: "pass", ...over,
});

describe("parseListUnsubscribe", () => {
  test("reads https and mailto targets from the angle brackets, ignores anything else", () => {
    const p = parseListUnsubscribe("<https://a.example/u>, <mailto:u@a.example?subject=x>, <ftp://nope>, <javascript:alert(1)>", "List-Unsubscribe=One-Click");
    expect(p.https).toEqual(["https://a.example/u"]);
    expect(p.mailto).toEqual(["mailto:u@a.example?subject=x"]);
    expect(p.oneClick).toBe(true);
    expect(parseListUnsubscribe("<https://a.example/u>", undefined).oneClick).toBe(false);
    expect(parseListUnsubscribe(undefined, undefined)).toEqual({ https: [], mailto: [], oneClick: false });
  });
});

describe("planUnsubscribe", () => {
  test("one-click needs https, the post header and a passing DKIM; otherwise it falls back to mailto, then to none", () => {
    expect(planUnsubscribe([cand()]).items[0]).toMatchObject({ id: "m1", method: "one_click", target: "https://shop.example.net/u/1", sender: "news@shop.example.net" });
    expect(planUnsubscribe([cand({ dkim: "fail" })]).items[0]).toMatchObject({ method: "mailto", target: "mailto:unsub@shop.example.net?subject=unsubscribe" });
    expect(planUnsubscribe([cand({ listUnsubscribe: "<https://shop.example.net/u/1>", listUnsubscribePost: undefined })]).items[0]).toMatchObject({ method: "none" });
  });

  test("scams get report_delete and never an unsubscribe target; non-bulk mail is left out", () => {
    const plan = planUnsubscribe([cand({ id: "s1", category: "scam" }), cand({ id: "p1", category: "personal", listUnsubscribe: undefined })]);
    expect(plan.items.map((i) => `${i.id}:${i.method}`)).toEqual(["s1:report_delete"]);
    expect(plan.items[0]!.target).toBeUndefined();
  });

  test("one item per sender, every item needs approval and says it cannot be undone, and the hash binds the payload", () => {
    const plan = planUnsubscribe([cand({ id: "a" }), cand({ id: "b" })]);
    expect(plan.items).toHaveLength(1);
    expect(plan.items[0]!.cannotUndo).toBe(true);
    expect(plan.hash).toBe(planHash("unsubscribe", plan.items));
  });

  test("an in-body link is not an input at all", () => {
    const c = { ...cand({ listUnsubscribe: undefined, listUnsubscribePost: undefined }), snippet: "unsubscribe here https://evil.test/x" } as UnsubscribeCandidate;
    expect(planUnsubscribe([c]).items[0]).toMatchObject({ method: "none" });
  });
});

describe("applyUnsubscribePlan", () => {
  const deps = () => {
    const posts: { url: string; body: string }[] = [];
    const mails: { to: string; subject: string }[] = [];
    return { posts, mails, deps: { postOneClick: async (url: string, body: string) => { posts.push({ url, body }); }, sendUnsubscribeMail: async (to: string, subject: string) => { mails.push({ to, subject }); } } };
  };

  test("a matching approval posts exactly the one-click body to the https url and sends the mailto", async () => {
    const plan = planUnsubscribe([cand(), cand({ id: "m2", address: "x@other.example.org", dkim: "fail", listUnsubscribe: "<mailto:u@other.example.org?subject=remove>" })]);
    const d = deps();
    const out = await applyUnsubscribePlan(plan, { hash: plan.hash, optOut: [] }, d.deps);
    expect(d.posts).toEqual([{ url: "https://shop.example.net/u/1", body: "List-Unsubscribe=One-Click" }]);
    expect(d.mails).toEqual([{ to: "u@other.example.org", subject: "remove" }]);
    expect(out.done).toHaveLength(2);
  });

  test("an opt-out is skipped, a stale hash does nothing, and a private-network url is refused", async () => {
    const plan = planUnsubscribe([cand()]);
    const d = deps();
    expect((await applyUnsubscribePlan(plan, { hash: plan.hash, optOut: ["m1"] }, d.deps)).done).toHaveLength(0);
    await expect(applyUnsubscribePlan(plan, { hash: "0".repeat(64), optOut: [] }, d.deps)).rejects.toThrow("the plan changed since it was approved");
    const local = planUnsubscribe([cand({ listUnsubscribe: "<https://192.168.1.5/u>" })]);
    const out = await applyUnsubscribePlan(local, { hash: local.hash, optOut: [] }, d.deps);
    expect(out.done).toHaveLength(0);
    expect(out.refused).toEqual([{ id: "m1", reason: "that address is on a private network" }]);
    expect(d.posts).toHaveLength(0);
  });
});
