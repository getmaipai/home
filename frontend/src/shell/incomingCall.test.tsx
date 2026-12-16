import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { Toaster, toast } from "sonner";
import { IncomingCall } from "@/shell/IncomingCall";
import { renderWithQueryClient } from "../../tests/renderWithQueryClient";
import type { Roster } from "@/lib/api";

const person = { id: "person-abc123" } as unknown as Roster;
const notice = (id: string, typeId: string) => ({ id, typeId, text: "Water the basil", level: "time_sensitive", createdAt: new Date().toISOString() });
const originalFetch = globalThis.fetch;
afterEach(() => { toast.dismiss(); cleanup(); globalThis.fetch = originalFetch; });

function Where() { const location = useLocation(); return <p>at {location.pathname}{location.search}</p>; }

function mount(enabled: boolean) {
  globalThis.fetch = mock((input: RequestInfo | URL) => Promise.resolve(Response.json(String(input).includes("/api/settings") ? [{ key: "notifications.call.enabled", value: enabled }] : [notice("old", "remind.due")]))) as unknown as typeof fetch;
  return renderWithQueryClient(<MemoryRouter><Toaster /><IncomingCall person={person} /><Routes><Route path="*" element={<Where />} /></Routes></MemoryRouter>);
}

async function arrive(queryClient: ReturnType<typeof mount>["queryClient"], typeId: string) {
  await waitFor(() => expect(queryClient.getQueryData(["notifications"])).toBeDefined());
  await waitFor(() => expect(queryClient.getQueryData(["settings-values", `person:${person.id}`])).toBeDefined());
  queryClient.setQueryData(["notifications"], [notice("new", typeId), notice("old", "remind.due")]);
}

describe("IncomingCall", () => {
  test("a new reminder rings, and Answer opens voice mode", async () => {
    const view = mount(true);
    await arrive(view.queryClient, "remind.due");
    fireEvent.click(await view.findByRole("button", { name: "Answer" }));
    await waitFor(() => expect(view.getByText("at /chat?wake=1")).toBeDefined());
  });

  test("it stays quiet when the person has not turned it on, and for other notices", async () => {
    for (const [enabled, typeId] of [[false, "remind.due"], [true, "task.finished"]] as const) {
      const view = mount(enabled);
      await arrive(view.queryClient, typeId);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(view.queryByText("MaiPai is calling")).toBeNull();
      cleanup();
    }
  });
});
