import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { api, type FamilyFree, type Roster } from "@/lib/api";
import { FamilyCalendarPage } from "./FamilyCalendarPage";

const person = { id: "p1", role: "adult", age_band: "adult" } as Roster;
const spies: Array<{ mockRestore: () => void }> = [];

afterEach(() => {
  cleanup();
  for (const s of spies.splice(0)) s.mockRestore();
});

function show(offered: boolean, free: FamilyFree) {
  spies.push(spyOn(api, "settingsCapabilities").mockResolvedValue({ robotsEnabled: false, familyCalendar: offered }));
  const read = spyOn(api, "familyCalendarFree").mockResolvedValue(free);
  spies.push(read);
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter><FamilyCalendarPage person={person} /></MemoryRouter>
    </QueryClientProvider>,
  );
  return { read, view };
}

const member = (id: string, name: string, status: "ok" | "unknown") => ({ personId: id, name, status, days: [] });

describe("family calendar screen", () => {
  test("names who could not be checked, says main calendar only, and never calls one calendar 'everyone'", async () => {
    const { view: screen } = show(true, { members: [member("a", "Sage", "ok"), member("b", "Quill", "unknown")], everyone: { basedOn: [], free: [] } });
    expect(await screen.findByText("Could not check: Quill")).toBeTruthy();
    expect(screen.getByText(/Main calendar only/)).toBeTruthy();
    expect(screen.getAllByText("Needs two calendars that can be checked").length).toBe(7);
    expect(screen.queryByText("Quill")).toBeNull();
  });

  test("offers the switch when nobody shares", async () => {
    const { view: screen } = show(true, { members: [], everyone: { basedOn: [], free: [] } });
    expect(await screen.findByText("Share mine")).toBeTruthy();
  });

  test("reads nothing for someone the calendar is not offered to", async () => {
    const { read, view: screen } = show(false, { members: [], everyone: { basedOn: [], free: [] } });
    expect(await screen.findByText("There is nothing here.")).toBeTruthy();
    expect(read).not.toHaveBeenCalled();
  });
});
