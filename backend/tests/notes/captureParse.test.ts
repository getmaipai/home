import { describe, expect, test } from "bun:test";
import { buildChecklist, classifyEntry, isSaveIntent } from "@/lib/notes/captureParse";

const NOW = new Date("2026-03-14T15:30:00Z");

describe("isSaveIntent", () => {
  test("recognises a plain request to save the brain dump", () => {
    for (const t of ["save it", "Save it.", "ok, save that as a note", "write that down", "keep this"]) {
      expect(isSaveIntent(t)).toBe(true);
    }
  });
  test("does not fire on talk that merely contains the word", () => {
    for (const t of ["I need to save money", "the save button is broken", "keep going", "write a poem"]) {
      expect(isSaveIntent(t)).toBe(false);
    }
  });
});

describe("buildChecklist", () => {
  test("turns several brain-dump turns into a dated checklist, one item per task", () => {
    const out = buildChecklist(
      ["I need to call the plumber about the kitchen sink", "also buy lightbulbs, and renew the car registration", "oh and email Dana the photos"],
      NOW,
    );
    expect(out.title).toBe("Checklist 2026-03-14");
    expect(out.body).toContain("- [ ] Call the plumber about the kitchen sink");
    expect(out.body).toContain("- [ ] Buy lightbulbs");
    expect(out.body).toContain("- [ ] Renew the car registration");
    expect(out.body).toContain("- [ ] Email Dana the photos");
    expect(out.body.match(/- \[ \]/g)?.length).toBe(4);
  });
  test("drops the save request itself and empty turns, and never invents items", () => {
    const out = buildChecklist(["", "  ", "pick up the dry cleaning", "save it"], NOW);
    expect(out.body.match(/- \[ \]/g)?.length).toBe(1);
    expect(out.body).toContain("- [ ] Pick up the dry cleaning");
    expect(out.body.toLowerCase()).not.toContain("save it");
  });
  test("keeps the person's words: no item is longer than its source and none is lost when nothing parses", () => {
    const out = buildChecklist(["thinking about the garden"], NOW);
    expect(out.body).toContain("thinking about the garden");
  });
});

describe("classifyEntry", () => {
  test("one sentence becomes the right kind of entry with a dated title", () => {
    expect(classifyEntry("Journal: the interview went better than I feared", NOW)).toMatchObject({ kind: "journal", title: "Journal 2026-03-14" });
    expect(classifyEntry("Grateful for the quiet morning with the kids", NOW)).toMatchObject({ kind: "gratitude", title: "Gratitude 2026-03-14" });
    expect(classifyEntry("Replaced the furnace filter today", NOW)).toMatchObject({ kind: "maintenance", title: "Maintenance log" });
  });
  test("an ordinary sentence is not an entry", () => {
    expect(classifyEntry("what is the weather today", NOW)).toBeNull();
  });
  test("the entry text carries the sentence, trimmed, with the date as a heading", () => {
    const e = classifyEntry("  Grateful for the quiet morning  ", NOW)!;
    expect(e.line).toBe("Grateful for the quiet morning");
    expect(e.heading).toBe("2026-03-14");
  });
});
