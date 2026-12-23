import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { db } from "@/db";
import { people } from "@/db/schema";
import { __resetSettingsCacheForTests, setValue } from "@/lib/settings";
import { childQuietTime, daysOf, insideWindow, quietTimeReply, studyModeActive, minutesOf } from "@/lib/childRest";
import { resetDb } from "../../tests/reset-db";

function addPerson(id: string, role: string) {
  const now = new Date().toISOString();
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  return db.select().from(people).all().find((row) => row.id === id)!;
}
const ALL = new Set([0, 1, 2, 3, 4, 5, 6]);
beforeEach(() => { resetDb(); __resetSettingsCacheForTests(); });
afterEach(() => { setSystemTime(); resetDb(); __resetSettingsCacheForTests(); });

describe("insideWindow", () => {
  const night = { from: 21 * 60, to: 7 * 60, days: ALL };
  test("an overnight window is open late evening and early morning, closed in the day", () => {
    expect(insideWindow(night, 3, 21 * 60)).toBe(true);
    expect(insideWindow(night, 3, 23 * 60 + 59)).toBe(true);
    expect(insideWindow(night, 4, 0)).toBe(true);
    expect(insideWindow(night, 4, 6 * 60 + 59)).toBe(true);
    expect(insideWindow(night, 4, 7 * 60)).toBe(false);
    expect(insideWindow(night, 4, 12 * 60)).toBe(false);
    expect(insideWindow(night, 4, 20 * 60 + 59)).toBe(false);
  });
  test("a same-day window is open inside it only", () => {
    const afternoon = { from: 15 * 60, to: 17 * 60, days: ALL };
    expect(insideWindow(afternoon, 2, 15 * 60)).toBe(true);
    expect(insideWindow(afternoon, 2, 16 * 60 + 59)).toBe(true);
    expect(insideWindow(afternoon, 2, 17 * 60)).toBe(false);
    expect(insideWindow(afternoon, 2, 14 * 60)).toBe(false);
  });
  test("the weekday map decides which evening starts the window, and the morning after belongs to that evening", () => {
    const fridayOnly = { from: 21 * 60, to: 7 * 60, days: new Set([5]) };
    expect(insideWindow(fridayOnly, 5, 22 * 60)).toBe(true); // Friday night
    expect(insideWindow(fridayOnly, 6, 3 * 60)).toBe(true); // Saturday early morning, still Friday's window
    expect(insideWindow(fridayOnly, 6, 22 * 60)).toBe(false); // Saturday night is not listed
    expect(insideWindow(fridayOnly, 5, 3 * 60)).toBe(false); // Friday early morning belongs to Thursday night
    expect(insideWindow(fridayOnly, 0, 3 * 60)).toBe(false);
  });
  test("from equal to to is no window, and an empty day list is never open", () => {
    expect(insideWindow({ from: 600, to: 600, days: ALL }, 1, 600)).toBe(false);
    expect(insideWindow({ from: 21 * 60, to: 7 * 60, days: new Set() }, 1, 22 * 60)).toBe(false);
  });
  test("helpers read only well-formed values", () => {
    expect(minutesOf("07:30")).toBe(450);
    expect(minutesOf("7:30")).toBeUndefined();
    expect(minutesOf(null)).toBeUndefined();
    expect([...daysOf(["mon", "fri", "nope", 3])].sort()).toEqual([1, 5]);
  });
});

describe("childQuietTime", () => {
  function setup(role: string) {
    const owner = addPerson("person-restowner", "owner");
    const person = addPerson("person-restkid", role);
    return { owner, person };
  }
  function turnOn(owner: ReturnType<typeof addPerson>, id: string, extra: Record<string, unknown> = {}) {
    const values: Record<string, unknown> = { "person.chat_quiet.enabled": true, "person.chat_quiet.from": "21:00", "person.chat_quiet.to": "07:00", ...extra };
    for (const [key, value] of Object.entries(values)) expect(setValue(owner, `person:${id}`, key, value).ok).toBe(true);
  }
  test("unset means off", () => {
    const { person } = setup("child");
    setSystemTime(new Date("2026-12-23T03:00:00Z"));
    expect(childQuietTime(person, new Date(), "UTC").active).toBe(false);
  });
  test("inside and outside the window, with the time it opens again", () => {
    const { owner, person } = setup("child");
    turnOn(owner, person.id);
    setSystemTime(new Date("2026-12-23T23:30:00Z"));
    expect(childQuietTime(person, new Date(), "UTC")).toEqual({ active: true, opensAt: 420, minutesLeft: 450 });
    setSystemTime(new Date("2026-12-23T12:00:00Z"));
    expect(childQuietTime(person, new Date(), "UTC").active).toBe(false);
  });
  test("the household time zone decides what now is", () => {
    const { owner, person } = setup("teen");
    turnOn(owner, person.id);
    setSystemTime(new Date("2026-12-23T03:00:00Z")); // 22:00 the evening before in Chicago, 12:00 in Tokyo
    expect(childQuietTime(person, new Date(), "America/Chicago").active).toBe(true);
    expect(childQuietTime(person, new Date(), "Asia/Tokyo").active).toBe(false);
    expect(childQuietTime(person, new Date(), "UTC").active).toBe(true);
  });
  test("the weekday list holds the window to the listed evenings", () => {
    const { owner, person } = setup("child");
    turnOn(owner, person.id, { "person.chat_quiet.days": ["fri"] });
    setSystemTime(new Date("2026-12-25T22:00:00Z")); // Friday night
    expect(childQuietTime(person, new Date(), "UTC").active).toBe(true);
    setSystemTime(new Date("2026-12-26T03:00:00Z")); // Saturday early morning
    expect(childQuietTime(person, new Date(), "UTC").active).toBe(true);
    setSystemTime(new Date("2026-12-26T22:00:00Z")); // Saturday night
    expect(childQuietTime(person, new Date(), "UTC").active).toBe(false);
  });
  test("an adult is never held, even with the keys written", () => {
    const { owner, person } = setup("adult");
    turnOn(owner, person.id);
    setSystemTime(new Date("2026-12-23T03:00:00Z"));
    expect(childQuietTime(person, new Date(), "UTC").active).toBe(false);
    expect(studyModeActive(person, new Date(), "UTC")).toBe(false);
  });
});

describe("studyModeActive", () => {
  test("off by default, on all day when only the switch is on, and held to a window when one is set", () => {
    const owner = addPerson("person-studyowner", "owner");
    const kid = addPerson("person-studykid", "child");
    setSystemTime(new Date("2026-12-23T16:00:00Z"));
    expect(studyModeActive(kid, new Date(), "UTC")).toBe(false);
    expect(setValue(owner, `person:${kid.id}`, "person.study_mode.enabled", true).ok).toBe(true);
    expect(studyModeActive(kid, new Date(), "UTC")).toBe(true);
    expect(setValue(owner, `person:${kid.id}`, "person.study_mode.from", "15:00").ok).toBe(true);
    expect(setValue(owner, `person:${kid.id}`, "person.study_mode.to", "17:00").ok).toBe(true);
    expect(studyModeActive(kid, new Date(), "UTC")).toBe(true);
    setSystemTime(new Date("2026-12-23T18:00:00Z"));
    expect(studyModeActive(kid, new Date(), "UTC")).toBe(false);
  });
});

describe("quietTimeReply", () => {
  test("is one fixed plain line naming when chat opens, in the person's language", () => {
    const kid = addPerson("person-replykid", "child");
    expect(quietTimeReply(kid, 7 * 60)).toBe("It is quiet time. Chat opens again at 7:00.");
    expect(quietTimeReply(kid, 7 * 60 + 30)).toBe("It is quiet time. Chat opens again at 7:30.");
    const owner = addPerson("person-replyowner", "owner");
    expect(setValue(owner, `person:${kid.id}`, "person.locale", "es").ok).toBe(true);
    expect(quietTimeReply(kid, 7 * 60)).toContain("7:00");
    expect(quietTimeReply(kid, 7 * 60)).not.toContain("quiet time");
  });
});

describe("narrowedToStudy", () => {
  test("keeps only learning tools in the offer and switches every creation and account gate off", async () => {
    const { narrowedToStudy } = await import("@/lib/turnMachine/toolGates");
    const everything = { budget: { tools_offered: ["websearch", "math", "generate_image", "make_band", "mail", "house", "tutor", "joke", "recall"] }, picturesOk: true, videosOk: true, musicOk: true, houseOk: true, mailOk: true, codeOk: true, answerImagesOk: true, householdIds: ["x"] };
    const out = narrowedToStudy(everything as never);
    expect(out.budget.tools_offered).toEqual(["websearch", "math", "tutor", "recall"]);
    expect([out.picturesOk, out.videosOk, out.musicOk, out.houseOk, out.mailOk, out.codeOk]).toEqual([false, false, false, false, false, false]);
    expect(out.householdIds).toEqual([]);
    expect(out.answerImagesOk).toBe(true);
  });
});
