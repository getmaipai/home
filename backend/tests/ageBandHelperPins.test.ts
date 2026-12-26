// Pins what each age band gets from code paths whose raw band comparisons moved to the shared helpers in lib/audience.
// Written before the change and run before and after it: same result both times.
import { describe, expect, test } from "bun:test";
import { languageLineFor, replyLanguageLineFor, translationLineFor } from "@/lib/turnMachine/languageLine";
import { readState } from "@/lib/proactive/personState";
import { stateStep, type Step } from "@/lib/proactive/stateLadder";
import { claimOutboundGrant } from "@/lib/outboundTaskGrant";
import { claimErrandGrant } from "@/lib/errandGrants";
import { claimGrant } from "@/lib/taskGrants";
import { promptIntentFor } from "@/lib/turnMachine/promptModules";

const BANDS = ["child", "teen", "adult", "guest", "unknown", "", undefined] as const;

const SAD_STEPS: Step[] = [1, 3, 3];
const LATE_STEPS: Step[] = [4, 4, 4];

describe("age band helper pins", () => {
  test("language lines: written adult only, for the locale line; adult only for reply and translation", () => {
    const got = BANDS.map((b) => [
      languageLineFor("es", "written", b as never) !== "",
      replyLanguageLineFor("es", "written", b as never, {}) !== "",
      replyLanguageLineFor("es", "spoken", b as never, {}) !== "",
      translationLineFor("es", "spoken", b as never) !== "",
      translationLineFor("es", "glance", b as never) !== "",
    ]);
    expect(got).toEqual([
      [false, false, false, false, false], [false, false, false, false, false], [true, true, true, true, false],
      [false, false, false, false, false], [false, false, false, false, false], [false, false, false, false, false], [false, false, false, false, false],
    ]);
  });

  test("past bedtime and moving: child gets child_up_late, teen and adult get up_late", () => {
    const run = (band: "child" | "teen" | "adult") => readState([{ kind: "movement", name: "moving" }], { band, minutesPastBedtime: 30, phoneMinutes: null, sitMinutes: null }, 1000).map((g) => g.signal);
    expect(run("child")).toEqual(["child_up_late"]);
    expect(run("teen")).toEqual(["up_late"]);
    expect(run("adult")).toEqual(["up_late"]);
  });

  test("state ladder: a child is capped at step 1 except for child_up_late", () => {
    const base = { lookout: "straight" as const, optIns: { phone: true, sitting: true, meals: true, medicine: true }, othersPresent: false, waveOff: false, checkedThisStretch: false, ignoredToday: 0, engaged: true, remarksAllowed: true };
    const step = (band: "child" | "teen" | "adult", signal: "sad" | "child_up_late") => stateStep({ ...base, band, guess: { signal, confidence: "high", since: 0, evidence: ["words"] } });
    const sad = (["child", "teen", "adult"] as const).map((b) => step(b, "sad"));
    const late = (["child", "teen", "adult"] as const).map((b) => step(b, "child_up_late"));
    expect(sad).toEqual(SAD_STEPS);
    expect(late).toEqual(LATE_STEPS);
  });

  test("grant claims refuse every band that is not adult", async () => {
    for (const band of ["child", "teen", "guest", "unknown", "", "owner"]) {
      expect(claimOutboundGrant({ personId: "p", taskId: "t", tool: "x", args: {}, band })).toEqual({ ok: false });
      expect(claimErrandGrant({ personId: "p", errandId: "e", band, scene: "movie" })).toBe(false);
      expect(await claimGrant({ personId: "p", taskId: "t", tool: "x", args: {}, band, tainted: false } as never)).toEqual({ ok: false });
    }
  });

  test("prompt intent band maps child, teen, anything else to adult", () => {
    const got = BANDS.map((b) => promptIntentFor([], "hello", { age_band: b }, {}, "chat" as never).band);
    expect(got).toEqual(["child", "teen", "adult", "adult", "adult", "adult", "adult"]);
  });
});
