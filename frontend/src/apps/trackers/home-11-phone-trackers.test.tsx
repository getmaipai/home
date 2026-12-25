import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { TrackerTable } from "@/apps/trackers/TrackerTable";
import type { PersonRosterEntry, TrackerDetail } from "@/lib/api";
import { stubMatchMedia } from "../../../tests/stubMatchMedia";

// HOME-11: on a phone each tracker row is a card (title, person, tick), not a wide table that scrolls sideways.
const ORIGINAL = window.matchMedia;
afterEach(() => { cleanup(); window.matchMedia = ORIGINAL; });
const PHONE = "(max-width: 639.98px)";

const COLUMNS = [{ id: "c-chore", name: "Chore", kind: "text" as const }, { id: "c-who", name: "Who", kind: "person" as const }, { id: "c-note", name: "Note", kind: "text" as const }, { id: "c-done", name: "Done", kind: "check" as const }];
const PEOPLE: PersonRosterEntry[] = [{ id: "person-a", display_name: "Sage", role: "owner" }, { id: "person-b", display_name: "Pippa", role: "child" }] as PersonRosterEntry[];
const tracker = (patch: Partial<TrackerDetail> = {}): TrackerDetail => ({
  id: "t1", scope: "household", owner_person_id: "person-a", title: "Chore chart", columns: COLUMNS, row_count: 2, can_edit: true, can_check: true, provenance: "hub", created_at: "", updated_at: "",
  rows: [
    { id: "r1", position: 1, cells: { "c-chore": "Bins", "c-who": "person-a", "c-done": false }, created_at: "", updated_at: "" },
    { id: "r2", position: 2, cells: { "c-chore": "Dishes", "c-who": "person-b", "c-done": true }, created_at: "", updated_at: "" },
  ], ...patch,
} as TrackerDetail);

function draw(t: TrackerDetail, onSave = mock(() => {})) {
  const view = render(<TrackerTable tracker={t} people={PEOPLE} who="" busy={false} onSave={onSave} onDelete={() => {}} />);
  return { view, onSave };
}

describe("home-11 trackers on a phone", () => {
  test("a phone shows a card per row with title, person and a tick, and no table", () => {
    stubMatchMedia({ [PHONE]: true });
    const { view } = draw(tracker());
    expect(view.queryByRole("table")).toBeNull();
    const cards = view.getAllByRole("listitem");
    expect(cards).toHaveLength(2);
    expect(view.getByLabelText("Chore, row 1")).toHaveValue("Bins");
    expect(cards[0]!.contains(view.getByLabelText("Chore, row 1"))).toBe(true);
    expect(view.getByLabelText("Who, row 1")).toHaveValue("person-a");
    expect(view.getByRole("checkbox", { name: "Done, row 1" })).toBeInTheDocument();
    expect(view.getByRole("checkbox", { name: "Done, row 2" })).toBeChecked();
  });

  test("each field on a card shows its own name above it, so Chore and Who are never bare boxes", () => {
    stubMatchMedia({ [PHONE]: true });
    const { view } = draw(tracker());
    const card = view.getAllByRole("listitem")[0]!;
    for (const name of ["Chore", "Who", "Note"]) expect(within(card).getByText(name)).toBeInTheDocument();
  });

  test("the tick is operable and saves the row", async () => {
    stubMatchMedia({ [PHONE]: true });
    const { view, onSave } = draw(tracker());
    fireEvent.click(view.getByRole("checkbox", { name: "Done, row 1" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith("r1", "c-done", true));
  });

  test("a person who may only check can still tick on a phone", async () => {
    stubMatchMedia({ [PHONE]: true });
    const { view, onSave } = draw(tracker({ can_edit: false }));
    fireEvent.click(view.getByRole("checkbox", { name: "Done, row 1" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith("r1", "c-done", true));
    expect(view.getByLabelText("Who, row 1")).toBeDisabled();
  });

  test("the wide screen keeps the table", () => {
    stubMatchMedia({ [PHONE]: false });
    const { view } = draw(tracker());
    expect(view.getByRole("table")).toBeInTheDocument();
  });

  test("the empty state shows on a phone", () => {
    stubMatchMedia({ [PHONE]: true });
    const { view } = draw(tracker({ rows: [] }));
    expect(view.getByText("No rows yet. Add the first one.")).toBeInTheDocument();
  });
});

describe("home-11 large text", () => {
  test("the settings fields can shrink below a fixed rem width so 200% text does not clip", async () => {
    const { readFileSync } = await import("node:fs");
    for (const file of ["TrackerPage.tsx", "TrackerList.tsx"]) {
      const source = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
      expect(source).not.toMatch(/flex min-w-(56|48) flex-1/);
    }
  });
});
