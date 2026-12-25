// HOME-03 layout: a device row is one text column (name, then the room below it), so a narrow phone or large text never clips the room.
import { afterEach, expect, mock, test } from "bun:test";
import { cleanup } from "@testing-library/react";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { HouseDevicePicker } from "@/apps/reminders/HouseDevicePicker";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

const original = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = original; });

test("each device row keeps its name and room in one wrapping column", async () => {
  globalThis.fetch = mock(() => Promise.resolve(Response.json({ status: "ok", refusal: null, devices: [{ name: "Porch light with a very long name to test wrapping at narrow widths", room: "Front porch and side entrance" }] }))) as unknown as typeof fetch;
  const view = renderWithQueryClient(<WakeWordPersonContext.Provider value={{ id: "p1", role: "owner" } as never}><HouseDevicePicker selected={[]} onChange={() => {}} /></WakeWordPersonContext.Provider>);
  const label = (await view.findByText(/Porch light with a very long name/)).closest("label") as HTMLElement;
  const room = view.getByText(/Front porch and side entrance/);
  // the label has exactly one child column, holding both lines
  expect(label.children).toHaveLength(1);
  const column = label.children[0] as HTMLElement;
  expect(column.className).toContain("min-w-0");
  expect(column.contains(room)).toBe(true);
  // the room sits on its own line below the name and may wrap
  expect(room.className).toContain("block");
  expect(room.className).toContain("break-words");
  // the row gives the label a shrinkable column
  expect(label.parentElement?.className).toContain("minmax(0,1fr)");
});
