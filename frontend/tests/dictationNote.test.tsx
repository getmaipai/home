// The dictation line names the place the hub says transcribes, never a fixed one.
import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, waitFor } from "@testing-library/react";
import { renderWithQueryClient } from "./renderWithQueryClient";
import { useDictationNote } from "@/lib/voice/useDictationNote";
import { api } from "@/lib/api";

const saved = api.sttStatus;
afterEach(() => { cleanup(); api.sttStatus = saved; });

function Note() { return <p>{useDictationNote() ?? "none"}</p>; }

for (const [where, line] of [["hub", "Turned into text on your home hub."], ["another_computer", "Turned into text on your other computer."], [null, "none"]] as const) {
  test(`transcribedOn ${where}`, async () => {
    const status = mock(async () => ({ installed: true, transcribedOn: where }));
    api.sttStatus = status as never;
    const view = renderWithQueryClient(<Note />);
    await waitFor(() => expect(status).toHaveBeenCalled());
    await waitFor(() => expect(view.container.textContent).toBe(line));
  });
}
