// Talk timing, step 3: the offer state. One pending offered line per robot, accepted by the same voice speaking again or by a held
// look, expired otherwise, with rate limits so a wrong guess stays a cheap head tilt. Every number is a starting value, unmeasured.
import { beforeEach, describe, expect, test } from "bun:test";
import { OFFER_TIMING, makeOfferState, offerStateFor, resetOfferStates } from "@/lib/robotAddressedOffer";

const T = 1_000_000;
const ASKED = "is it going to rain";

describe("the starting values", () => {
  test("sit in one place", () => {
    expect(OFFER_TIMING).toEqual({
      acceptMs: 2000, gestureLeadMs: 1000, lineGraceMs: 4000, msPerChar: 65,
      offerGapMs: 20_000, offerWindowMs: 600_000, offerMaxPerWindow: 3,
      unacceptedRun: 2, directionMuteMs: 300_000, noticeGapMs: 30_000,
    });
  });
});

describe("making an offer", () => {
  test("an offer verdict asks for the gesture and keeps the line", () => {
    const s = makeOfferState();
    expect(s.pending()).toBeNull();
    expect(s.onLine({ text: ASKED, nowMs: T, verdict: "offer", directionRad: 1.0 })).toEqual({ action: "offer", bearingRad: 1.0, reason: "offer" });
    expect(s.pending()).toEqual({ text: ASKED, atMs: T, directionRad: 1.0 });
  });

  test("an offer with no direction carries no bearing", () => {
    const s = makeOfferState();
    const result = s.onLine({ text: ASKED, nowMs: T, verdict: "offer" });
    expect(result).toEqual({ action: "offer", reason: "offer" });
    expect("bearingRad" in result).toBe(false);
    expect(s.pending()).toEqual({ text: ASKED, atMs: T });
  });

  test("an ignore verdict with nothing pending is ignored", () => {
    const s = makeOfferState();
    expect(s.onLine({ text: "pass the salt", nowMs: T, verdict: "ignore", directionRad: 1.0 })).toEqual({ action: "ignore", reason: "verdict" });
  });

  test("an answer verdict with nothing pending answers that line alone", () => {
    const s = makeOfferState();
    expect(s.onLine({ text: "Reachy, what time is it?", nowMs: T, verdict: "answer", directionRad: 1.0 })).toEqual({ action: "answer", texts: ["Reachy, what time is it?"], accepted: false, reason: "addressed" });
  });
});

describe("accepting an offer", () => {
  test("the same direction speaking again in the window answers the pending line and the new one", () => {
    const s = makeOfferState();
    s.onLine({ text: ASKED, nowMs: T, verdict: "offer", directionRad: 1.0 });
    // 15 characters at 65 ms each: the line is taken to have started at T + 1525, inside the 3000 ms window.
    expect(s.onLine({ text: "tomorrow I mean", nowMs: T + 2500, verdict: "ignore", directionRad: 1.1 })).toEqual({ action: "answer", texts: [ASKED, "tomorrow I mean"], accepted: true, reason: "offer_accepted" });
    expect(s.pending()).toBeNull();
  });

  test("a line with no direction counts as the same voice", () => {
    const s = makeOfferState();
    s.onLine({ text: ASKED, nowMs: T, verdict: "offer", directionRad: 1.0 });
    expect(s.onLine({ text: "tomorrow I mean", nowMs: T + 2500, verdict: "offer" })).toEqual({ action: "answer", texts: [ASKED, "tomorrow I mean"], accepted: true, reason: "offer_accepted" });
  });

  test("a known start time decides, not the arrival time", () => {
    const s = makeOfferState();
    s.onLine({ text: ASKED, nowMs: T, verdict: "offer", directionRad: 1.0 });
    expect(s.onLine({ text: "tomorrow I mean, around noon or so", nowMs: T + 6000, startedAtMs: T + 2500, verdict: "ignore", directionRad: 1.0 })).toEqual({ action: "answer", texts: [ASKED, "tomorrow I mean, around noon or so"], accepted: true, reason: "offer_accepted" });
  });

  test("a line from the same direction that started after the window ends the offer and is handled on its own", () => {
    const s = makeOfferState();
    s.onLine({ text: ASKED, nowMs: T, verdict: "offer", directionRad: 1.0 });
    expect(s.onLine({ text: "anyway", nowMs: T + 6000, startedAtMs: T + 3500, verdict: "ignore", directionRad: 1.0 })).toEqual({ action: "ignore", reason: "verdict" });
    expect(s.pending()).toBeNull();
  });

  test("a line that arrives after the grace is too late even if it started in time", () => {
    const s = makeOfferState();
    s.onLine({ text: ASKED, nowMs: T, verdict: "offer", directionRad: 1.0 });
    expect(s.onLine({ text: "tomorrow", nowMs: T + 7001, startedAtMs: T + 2000, verdict: "ignore", directionRad: 1.0 })).toEqual({ action: "ignore", reason: "verdict" });
    expect(s.pending()).toBeNull();
  });

  test("a broadcast line from that direction is not an accept, and ends the offer", () => {
    const s = makeOfferState();
    s.onLine({ text: ASKED, nowMs: T, verdict: "offer", directionRad: 1.0 });
    expect(s.onLine({ text: "coming up after the break", nowMs: T + 2500, verdict: "ignore", broadcast: true, directionRad: 1.0 })).toEqual({ action: "ignore", reason: "broadcast" });
    expect(s.pending()).toBeNull();
  });

  test("another direction neither accepts nor ends the offer", () => {
    const s = makeOfferState();
    s.onLine({ text: ASKED, nowMs: T, verdict: "offer", directionRad: 1.0 });
    expect(s.onLine({ text: "pass the salt", nowMs: T + 1500, verdict: "ignore", directionRad: 2.5 })).toEqual({ action: "ignore", reason: "verdict" });
    expect(s.pending()).toEqual({ text: ASKED, atMs: T, directionRad: 1.0 });
    expect(s.onLine({ text: "tomorrow I mean", nowMs: T + 2600, verdict: "ignore", directionRad: 1.0 })).toEqual({ action: "answer", texts: [ASKED, "tomorrow I mean"], accepted: true, reason: "offer_accepted" });
  });

  test("an addressed line from the offered direction answers both lines", () => {
    const s = makeOfferState();
    s.onLine({ text: ASKED, nowMs: T, verdict: "offer", directionRad: 1.0 });
    expect(s.onLine({ text: "Reachy?", nowMs: T + 2000, verdict: "answer", directionRad: 1.0 })).toEqual({ action: "answer", texts: [ASKED, "Reachy?"], accepted: true, reason: "offer_accepted" });
  });

  test("an addressed line from elsewhere is answered alone and drops the offer", () => {
    const s = makeOfferState();
    s.onLine({ text: ASKED, nowMs: T, verdict: "offer", directionRad: 1.0 });
    expect(s.onLine({ text: "Reachy, stop.", nowMs: T + 2000, verdict: "answer", directionRad: 2.5 })).toEqual({ action: "answer", texts: ["Reachy, stop."], accepted: false, reason: "addressed" });
    expect(s.pending()).toBeNull();
  });

  test("a held look at the robot inside the window accepts", () => {
    const s = makeOfferState();
    expect(s.onFacing(T, true)).toBeNull();
    s.onLine({ text: ASKED, nowMs: T, verdict: "offer", directionRad: 1.0 });
    expect(s.onFacing(T + 1500, false)).toBeNull();
    expect(s.onFacing(T + 1500, true)).toEqual({ action: "answer", texts: [ASKED], accepted: true, reason: "offer_accepted_facing" });
    expect(s.pending()).toBeNull();
  });

  test("a look after the window does not accept", () => {
    const s = makeOfferState();
    s.onLine({ text: ASKED, nowMs: T, verdict: "offer", directionRad: 1.0 });
    expect(s.onFacing(T + 3001, true)).toBeNull();
  });
});

describe("an offer nobody takes", () => {
  test("expires after the window and the grace", () => {
    const s = makeOfferState();
    s.onLine({ text: ASKED, nowMs: T, verdict: "offer", directionRad: 1.0 });
    expect(s.expire(T + 7000)).toBeNull();
    expect(s.expire(T + 7001)).toEqual({ text: ASKED, atMs: T, directionRad: 1.0 });
    expect(s.pending()).toBeNull();
    expect(s.expire(T + 8000)).toBeNull();
  });
});

describe("rate limits", () => {
  test("no second offer while one is pending", () => {
    const s = makeOfferState();
    s.onLine({ text: ASKED, nowMs: T, verdict: "offer", directionRad: 1.0 });
    expect(s.onLine({ text: "what about you", nowMs: T + 1000, verdict: "offer", directionRad: 2.5 })).toEqual({ action: "ignore", reason: "offer_pending" });
  });

  test("at most one offer per 20 seconds", () => {
    const s = makeOfferState();
    s.onLine({ text: ASKED, nowMs: T, verdict: "offer", directionRad: 0.0 });
    expect(s.onLine({ text: "what about you", nowMs: T + 19_999, verdict: "offer", directionRad: 1.0 })).toEqual({ action: "ignore", reason: "offer_gap" });
    expect(s.onLine({ text: "what about you", nowMs: T + 20_000, verdict: "offer", directionRad: 1.0 })).toEqual({ action: "offer", bearingRad: 1.0, reason: "offer" });
  });

  test("at most three offers per 10 minutes", () => {
    const s = makeOfferState();
    expect(s.onLine({ text: "one", nowMs: T, verdict: "offer", directionRad: 0.0 }).action).toBe("offer");
    expect(s.onLine({ text: "two", nowMs: T + 30_000, verdict: "offer", directionRad: 1.0 }).action).toBe("offer");
    expect(s.onLine({ text: "three", nowMs: T + 60_000, verdict: "offer", directionRad: 2.0 }).action).toBe("offer");
    expect(s.onLine({ text: "four", nowMs: T + 90_000, verdict: "offer", directionRad: 3.0 })).toEqual({ action: "ignore", reason: "offer_window" });
    expect(s.onLine({ text: "five", nowMs: T + 600_001, verdict: "offer", directionRad: 3.0 })).toEqual({ action: "offer", bearingRad: 3.0, reason: "offer" });
  });

  test("two unaccepted offers in a row from one direction mute its offers for 5 minutes", () => {
    const s = makeOfferState();
    expect(s.onLine({ text: "who wants to be a millionaire", nowMs: T, verdict: "offer", directionRad: 1.0 }).action).toBe("offer");
    expect(s.onLine({ text: "is that your final answer", nowMs: T + 30_000, verdict: "offer", directionRad: 1.05 }).action).toBe("offer");
    // The second offer lapses at T + 37_000; the mute runs 300_000 ms from there.
    expect(s.onLine({ text: "would you like to phone a friend", nowMs: T + 60_000, verdict: "offer", directionRad: 1.0 })).toEqual({ action: "ignore", reason: "direction_muted" });
    expect(s.onLine({ text: "what do you think", nowMs: T + 336_999, verdict: "offer", directionRad: 0.9 })).toEqual({ action: "ignore", reason: "direction_muted" });
    expect(s.onLine({ text: "what do you think", nowMs: T + 337_001, verdict: "offer", directionRad: 1.0 })).toEqual({ action: "offer", bearingRad: 1.0, reason: "offer" });
  });

  test("a muted direction does not mute another direction", () => {
    const s = makeOfferState();
    s.onLine({ text: "one", nowMs: T, verdict: "offer", directionRad: 1.0 });
    s.onLine({ text: "two", nowMs: T + 30_000, verdict: "offer", directionRad: 1.0 });
    expect(s.onLine({ text: "is anyone hungry", nowMs: T + 60_000, verdict: "offer", directionRad: 2.5 })).toEqual({ action: "offer", bearingRad: 2.5, reason: "offer" });
  });

  test("a broadcast line counts as an unaccepted offer", () => {
    const s = makeOfferState();
    s.onLine({ text: "one", nowMs: T, verdict: "offer", directionRad: 1.0 });
    s.onLine({ text: "coming up next", nowMs: T + 2000, verdict: "ignore", broadcast: true, directionRad: 1.0 });
    s.onLine({ text: "two", nowMs: T + 30_000, verdict: "offer", directionRad: 1.0 });
    s.onLine({ text: "stay tuned", nowMs: T + 32_000, verdict: "ignore", broadcast: true, directionRad: 1.0 });
    expect(s.onLine({ text: "three", nowMs: T + 60_000, verdict: "offer", directionRad: 1.0 })).toEqual({ action: "ignore", reason: "direction_muted" });
  });

  test("an addressed line from a muted direction is answered and lifts the mute", () => {
    const s = makeOfferState();
    s.onLine({ text: "one", nowMs: T, verdict: "offer", directionRad: 1.0 });
    s.onLine({ text: "two", nowMs: T + 30_000, verdict: "offer", directionRad: 1.0 });
    expect(s.onLine({ text: "Reachy, what time is it?", nowMs: T + 50_000, verdict: "answer", directionRad: 1.0 })).toEqual({ action: "answer", texts: ["Reachy, what time is it?"], accepted: false, reason: "addressed" });
    // Lift the 10 minute cap so only the mute is under test.
    const open = makeOfferState({ offerMaxPerWindow: 10 });
    open.onLine({ text: "one", nowMs: T, verdict: "offer", directionRad: 1.0 });
    open.onLine({ text: "two", nowMs: T + 30_000, verdict: "offer", directionRad: 1.0 });
    open.onLine({ text: "Reachy, what time is it?", nowMs: T + 50_000, verdict: "answer", directionRad: 1.0 });
    expect(open.onLine({ text: "and tomorrow", nowMs: T + 60_000, verdict: "offer", directionRad: 1.0 })).toEqual({ action: "offer", bearingRad: 1.0, reason: "offer" });
  });

  test("an accepted offer breaks the run of unaccepted ones", () => {
    const s = makeOfferState({ offerMaxPerWindow: 10 });
    s.onLine({ text: "one", nowMs: T, verdict: "offer", directionRad: 1.0 });
    s.onLine({ text: "two", nowMs: T + 30_000, verdict: "offer", directionRad: 1.0 });
    expect(s.onLine({ text: "yes you", nowMs: T + 31_500, verdict: "ignore", directionRad: 1.0 }).action).toBe("answer");
    s.onLine({ text: "three", nowMs: T + 60_000, verdict: "offer", directionRad: 1.0 });
    expect(s.onLine({ text: "four", nowMs: T + 90_000, verdict: "offer", directionRad: 1.0 })).toEqual({ action: "offer", bearingRad: 1.0, reason: "offer" });
  });

  test("offers with no direction never mute anything", () => {
    const s = makeOfferState({ offerMaxPerWindow: 10 });
    s.onLine({ text: "one", nowMs: T, verdict: "offer" });
    s.onLine({ text: "two", nowMs: T + 30_000, verdict: "offer" });
    expect(s.onLine({ text: "three", nowMs: T + 60_000, verdict: "offer" })).toEqual({ action: "offer", reason: "offer" });
  });
});

describe("the notice glance", () => {
  test("at most one glance per 30 seconds", () => {
    const s = makeOfferState();
    expect(s.onLine({ text: "Reachy is acting weird", nowMs: T, verdict: "notice", directionRad: 0.5 })).toEqual({ action: "notice", bearingRad: 0.5, reason: "notice" });
    expect(s.onLine({ text: "ask Reachy later", nowMs: T + 29_999, verdict: "notice", directionRad: 0.5 })).toEqual({ action: "ignore", reason: "notice_gap" });
    expect(s.onLine({ text: "ask Reachy later", nowMs: T + 30_000, verdict: "notice", directionRad: 0.5 })).toEqual({ action: "notice", bearingRad: 0.5, reason: "notice" });
  });

  test("no glance while an offer is pending from another direction", () => {
    const s = makeOfferState();
    s.onLine({ text: ASKED, nowMs: T, verdict: "offer", directionRad: 1.0 });
    expect(s.onLine({ text: "Reachy is acting weird", nowMs: T + 1000, verdict: "notice", directionRad: 2.5 })).toEqual({ action: "ignore", reason: "offer_pending" });
  });
});

describe("one state per robot", () => {
  beforeEach(() => resetOfferStates());

  test("the same robot gets the same state, another robot its own", () => {
    const a = offerStateFor("robot-a");
    expect(offerStateFor("robot-a")).toBe(a);
    a.onLine({ text: ASKED, nowMs: T, verdict: "offer", directionRad: 1.0 });
    expect(offerStateFor("robot-b").pending()).toBeNull();
    resetOfferStates();
    expect(offerStateFor("robot-a").pending()).toBeNull();
  });
});
