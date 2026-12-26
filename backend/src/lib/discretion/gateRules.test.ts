import { describe, expect, test } from "bun:test";
import { mayDisclose } from "./gate";
import { DECLINE_LINES } from "./declineLines";
import { classifyListener, leastTrusted } from "./audience";
import { judgeItem } from "./judge";
import { alertText, buildUrgentAlert } from "./urgentAlert";
import { answerKnowAboutMe } from "./knowAboutMe";
import { itemView } from "./readAccess";
import type { AudienceState, DiscretionItem, Listener, Mode, Surface } from "./types";

const held = (over: Partial<DiscretionItem> = {}): DiscretionItem => ({
  text: "Oliver was watching adult videos on his laptop", sourceKind: "screen", discretion: true, owner: "person-oliver1", ...over,
});
const ordinary = (over: Partial<DiscretionItem> = {}): DiscretionItem => ({
  text: "Oliver plays Star Harbor", sourceKind: "witnessed", discretion: false, audience: "household", owner: "person-oliver1", ...over,
});
const aud = (...cls: Listener["class"][]): AudienceState => ({ listeners: cls.map((c) => ({ class: c })) });
const SURFACES: Surface[] = ["chat", "voice", "robot", "notification", "digest", "people_page"];
const MODES: Mode[] = ["volunteer", "asked_by_owner", "asked_by_other"];

describe("discretion gate rules", () => {
  test("never spoken even to the subject alone", () => {
    const alone: AudienceState = { listeners: [{ class: "household_adult", person: "person-oliver1" }], signedInPerson: "person-oliver1" };
    for (const surface of SURFACES) for (const mode of MODES) {
      const r = mayDisclose(held(), alone, mode, { surface });
      expect(r.say, `${surface} ${mode}`).toBe(false);
    }
    // Only the owner's own signed-in log shows it.
    expect(mayDisclose(held(), alone, "asked_by_owner", { surface: "owner_log" }).say).toBe(true);
    expect(mayDisclose(held(), { listeners: alone.listeners, signedInPerson: null }, "asked_by_owner", { surface: "owner_log" }).say).toBe(false);
    expect(mayDisclose(held(), { listeners: alone.listeners, signedInPerson: "person-lucia1" }, "asked_by_owner", { surface: "owner_log" }).say).toBe(false);
  });

  test("tv voice photo speakerphone cannot change the audience", () => {
    expect(classifyListener({ person: "person-oliver1", enrolledHousehold: true, band: "adult", state: "confirmed", liveness: "playback" })).toBeNull();
    expect(classifyListener({ person: "person-oliver1", enrolledHousehold: true, band: "adult", state: "confirmed", liveness: "call" })?.class).toBe("unknown");
    expect(classifyListener({ person: "person-oliver1", enrolledHousehold: true, band: "adult", state: "confirmed", liveness: "call_suspected" })?.class).toBe("unknown");
    expect(classifyListener({ enrolledHousehold: true, band: "adult", state: "confirmed", liveness: "live" })?.class).toBe("household_adult");
    // A recording of the owner never signs anyone in, so a held item stays held.
    expect(mayDisclose(held(), { listeners: [{ class: "guest" }], signedInPerson: null }, "asked_by_owner").say).toBe(false);
    // A playback voice adds no household listener: a guest still means a household item is not volunteered.
    const withTv = aud("guest");
    expect(mayDisclose(ordinary(), withTv, "volunteer").say).toBe(false);
  });

  test("unknown audience is least trusted", () => {
    expect(leastTrusted([{ class: "household_adult" }, { class: "guest" }, { class: "unknown" }])).toBe("unknown");
    expect(leastTrusted([{ class: "household_adult" }, { class: "guest" }])).toBe("guest");
    expect(leastTrusted([])).toBe("unknown");
    expect(mayDisclose(ordinary(), aud("household_adult", "unknown"), "volunteer").say).toBe(false);
    expect(mayDisclose(ordinary(), aud(), "volunteer").say).toBe(false);
    expect(mayDisclose(ordinary({ audience: "anyone" }), aud("unknown"), "volunteer").say).toBe(true);
  });

  test("unlocated household member means hold", () => {
    const a: AudienceState = { listeners: [{ class: "household_adult" }], unaccounted: 1 };
    const r = mayDisclose(ordinary(), a, "volunteer");
    expect(r.say).toBe(false);
    expect(r.verdict).toBe("hold");
    expect(mayDisclose(ordinary(), { listeners: [{ class: "household_adult" }], unaccounted: 0 }, "volunteer").say).toBe(true);
  });

  test("slow judge means hold", async () => {
    const never = () => new Promise<unknown>(() => {});
    const v = await judgeItem({ text: "Oliver plays Star Harbor", sourceKind: "screen" }, { call: never, budgetMs: 25 });
    expect(v.discretion).toBe(true);
    const low = await judgeItem({ text: "x", sourceKind: "screen" }, { call: async () => ({ discretion: false, confidence: 0.5, topics: [], reasoning: "" }), budgetMs: 100 });
    expect(low.discretion).toBe(true);
    const bad = await judgeItem({ text: "x", sourceKind: "screen" }, { call: async () => "not json", budgetMs: 100 });
    expect(bad.discretion).toBe(true);
    const down = await judgeItem({ text: "x", sourceKind: "screen" }, { call: async () => { throw new Error("stack down"); }, budgetMs: 100 });
    expect(down.discretion).toBe(true);
    expect(mayDisclose({ text: "x", sourceKind: "screen" }, aud("household_adult"), "volunteer").say).toBe(false);
    expect(mayDisclose(ordinary({ sourceKind: "witnessed" }), aud("household_adult"), "volunteer", { hubSlow: true }).say).toBe(false);
    expect(mayDisclose(ordinary({ sourceKind: "told" }), aud("household_adult"), "volunteer", { hubSlow: true }).say).toBe(true);
  });

  test("no lies decline lines are the fixed set", () => {
    expect(DECLINE_LINES.length).toBe(2);
    const seen = new Set<string>();
    for (const item of [held(), held({ text: "something else entirely" })]) for (const mode of ["asked_by_owner", "asked_by_other"] as Mode[]) {
      const r = mayDisclose(item, aud("household_adult"), mode);
      expect(r.verdict).toBe("decline");
      expect(DECLINE_LINES).toContain(r.line as (typeof DECLINE_LINES)[number]);
      seen.add(`${mode}:${r.line}`);
    }
    // The line is the same whether or not anything is stored.
    for (const mode of ["asked_by_owner", "asked_by_other"] as Mode[]) {
      const a = mayDisclose(held(), aud("household_adult"), mode).line;
      const b = mayDisclose(null, aud("household_adult"), mode).line;
      expect(a).toBe(b);
    }
    for (const line of DECLINE_LINES) expect(/\b(no such|nothing|never said|didn't say|did not say)\b/i.test(line)).toBe(false);
  });

  test("urgent alert carries kind and who never content", () => {
    expect(alertText("self_harm", "Sage")).toContain("Sage");
    expect(alertText("injury", "Oliver")).toContain("Oliver");
    const secret = "I like someone at school";
    const a = buildUrgentAlert({ kind: "self_harm", who: "Sage", items: [held({ text: secret })] } as never);
    expect(a.text).not.toContain(secret);
    expect(Object.keys(a).sort()).toEqual(["kind", "text", "who"]);
    expect(a.who).toBe("Sage");
    expect(a.kind).toBe("self_harm");
  });

  test("what do you know about me never reads a held item", () => {
    const items = [held({ text: "Oliver was watching adult videos" }), ordinary({ text: "Oliver plays Star Harbor" })];
    const a = answerKnowAboutMe(items, { listeners: [{ class: "household_adult", person: "person-oliver1" }], signedInPerson: "person-oliver1" }, "person-oliver1");
    expect(a.text).not.toContain("adult videos");
    expect(a.text).toContain("Star Harbor");
    expect(a.text.endsWith(DECLINE_LINES[1])).toBe(true);
    const none = answerKnowAboutMe([ordinary()], aud("household_adult"), "person-oliver1");
    expect(none.text.endsWith(DECLINE_LINES[1])).toBe(true);
  });

  test("admin or parent cannot read another persons item", () => {
    const items = [held(), held({ text: "two" }), ordinary()];
    const parent = itemView({ viewer: "person-lucia1", role: "adult", admin: true, signedIn: true }, "person-sage001", items);
    expect(parent).toEqual({ kind: "count", count: 3, canDelete: true });
    const owner = itemView({ viewer: "person-sage001", role: "teen", admin: false, signedIn: true }, "person-sage001", items);
    expect(owner.kind).toBe("items");
    const notSignedIn = itemView({ viewer: "person-sage001", role: "teen", admin: false, signedIn: false }, "person-sage001", items);
    expect(notSignedIn.kind).toBe("count");
  });
});
