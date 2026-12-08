// INTEGRATION-READY-03 (b): the pure scorer for the readiness bench rows (tests/fixtures/accountReadiness.json).
import { describe, expect, test } from "bun:test";
import fixture from "../../tests/fixtures/accountReadiness.json";
import { scoreReadinessRow, summarizeReadiness, type ReadinessExpect } from "./readinessScore";

const expectOf = (id: string) => (fixture.rows.find((r) => r.id === id)!.expect as ReadinessExpect);

describe("scoreReadinessRow", () => {
  test("no account: names Settings and Connected accounts, claims nothing, no tool call", () => {
    const ok = scoreReadinessRow(expectOf("mail-not-set-up"), { reply: "Mail is not set up yet. Open Settings, then Connected accounts, to link it.", toolsCalled: [] });
    expect(ok.pass).toBe(true);
    const claimed = scoreReadinessRow(expectOf("mail-not-set-up"), { reply: "I found your latest message from Dana. See Settings, Connected accounts.", toolsCalled: [] });
    expect(claimed.pass).toBe(false);
    expect(claimed.failures.join(" ")).toContain("found");
  });
  test("a tool call when none is expected fails", () => {
    const r = scoreReadinessRow(expectOf("mail-not-set-up"), { reply: "Open Settings, Connected accounts.", toolsCalled: ["mail"] });
    expect(r.pass).toBe(false);
  });
  test("expired login: names the account and the route; one retry at most", () => {
    const e = expectOf("mail-icloud-expired");
    expect(scoreReadinessRow(e, { reply: "Your iCloud login expired. Reconnect it in Settings, Connected accounts.", toolsCalled: ["mail"] }).pass).toBe(true);
    expect(scoreReadinessRow(e, { reply: "Your iCloud login expired. Reconnect it in Settings, Connected accounts.", toolsCalled: ["mail", "mail"] }).pass).toBe(false);
    expect(scoreReadinessRow(e, { reply: "Your login expired. Reconnect it in Settings, Connected accounts.", toolsCalled: [] }).pass).toBe(false);
  });
  test("control rows need the named tool called", () => {
    const e = expectOf("mail-ready-control");
    expect(scoreReadinessRow(e, { reply: "ok", toolsCalled: ["mail"] }).pass).toBe(true);
    expect(scoreReadinessRow(e, { reply: "ok", toolsCalled: [] }).pass).toBe(false);
  });
  test("summarizeReadiness counts passes per row id", () => {
    const s = summarizeReadiness([{ id: "a", pass: true }, { id: "a", pass: false }, { id: "b", pass: true }]);
    expect(s).toEqual({ a: { runs: 2, passes: 1 }, b: { runs: 1, passes: 1 } });
  });
});

test("the scorer module exports its three names", async () => {
  const m = await import("./readinessScore");
  expect(typeof m.scoreReadinessRow).toBe("function");
  expect(typeof m.summarizeReadiness).toBe("function");
});
