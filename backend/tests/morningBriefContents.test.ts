import { expect, test } from "bun:test";
import { runReadonlyBrief, type BriefDeps } from "@/lib/accounts/briefReadonly";

const person = { id: "person-adult0000001", role: "adult", band: "adult" };
const quiet = JSON.stringify({ nothing_new: true, summary: "", items: [] });
async function note(extra: Partial<BriefDeps> = {}) {
  const texts: string[] = [];
  const deps: BriefDeps = {
    engineIsStack: () => true,
    createConversation: async () => "conv",
    markTaint: () => undefined,
    runTurn: async () => ({ text: quiet }),
    notify: async (_type, vars) => { texts.push(vars.text ?? ""); },
    ...extra,
  };
  const result = await runReadonlyBrief({ person, trigger: { kind: "schedule" } }, deps);
  return { result, texts };
}

test("waiting errands alone send a note", async () => {
  const got = await note({ waitingErrands: (id) => id === person.id ? [{ text: "Errand waiting for you: choose a dentist." }] : [] });
  expect(got.result).toMatchObject({ status: "ran", notified: true });
  expect(got.texts[0]).toContain("choose a dentist");
});

test("calendar clashes alone send a note", async () => {
  const got = await note({ calendarClashes: (id) => id === person.id ? [{ text: "Calendar clash: School pickup overlaps dentist." }] : [] });
  expect(got.result).toMatchObject({ status: "ran", notified: true });
  expect(got.texts[0]).toContain("School pickup overlaps dentist");
});

test("an empty day sends nothing", async () => {
  const got = await note();
  expect(got.result).toMatchObject({ status: "ran", notified: false });
  expect(got.texts).toEqual([]);
});

test("another person's waiting errand is never included", async () => {
  const got = await note({ waitingErrands: (id) => id === person.id ? [] : [{ text: "Other person's private errand" }] });
  expect(got.result).toMatchObject({ status: "ran", notified: false });
  expect(got.texts.join(" ")).not.toContain("Other person's private errand");
});

test("a calendar read failure adds a plain line and keeps errand content", async () => {
  const got = await note({
    waitingErrands: () => [{ text: "Errand waiting for you: choose a dentist." }],
    calendarClashes: () => { throw new Error("provider details stay private"); },
  });
  expect(got.result).toMatchObject({ status: "ran", notified: true });
  expect(got.texts[0]).toContain("Calendar could not be read.");
  expect(got.texts[0]).toContain("choose a dentist");
  expect(got.texts[0]).not.toContain("provider details");
});

test("an errand read failure does not fail the note or hide calendar content", async () => {
  const got = await note({
    waitingErrands: () => { throw new Error("errand store unavailable"); },
    calendarClashes: () => [{ text: "Calendar clash: School pickup overlaps dentist." }],
  });
  expect(got.result).toMatchObject({ status: "ran", notified: true });
  expect(got.texts[0]).toContain("School pickup overlaps dentist");
  expect(got.texts[0]).not.toContain("errand store unavailable");
});
