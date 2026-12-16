import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { PlacesSection } from "@/apps/settings/PlacesSection";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

afterEach(cleanup);

const PLACE_A = { id: "place-a", name: "Kitchen", views: 2, updated_at: "2026-10-13T12:00:00.000Z", things: [{ id: "thing-1", label: "kettle", class: "appliance", brand: "Fellow", model: "Stagg", color: null, text: null, guesses: [{ statement: "Likely a kettle (Fellow Stagg)", confidence: 0.9, source_urls: ["https://example.com/kettle"] }], stability: 0.8, times_seen: 3, last_seen_at: "2026-10-13T12:00:00.000Z" }] };
const PLACE_B = { id: "place-b", name: "Study", views: 1, updated_at: "2026-10-12T09:30:00.000Z", things: [] };

function stubFetch(actions: string[], renames: Array<{ id: string; name: string }> = []) {
  const original = globalThis.fetch;
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const thingDelete = url.match(/\/api\/place-memory\/things\/([^/?]+)$/);
    if (thingDelete && init?.method === "DELETE") {
      actions.push(`forget-thing:${thingDelete[1]}`);
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    const placeDelete = url.match(/\/api\/place-memory\/([^/?]+)$/);
    if (placeDelete && init?.method === "DELETE") {
      actions.push(`forget-place:${placeDelete[1]}`);
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    if (url.endsWith("/api/place-memory") && init?.method === "DELETE") {
      actions.push("forget-all");
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    if (url.endsWith("/api/place-memory") && init?.method === "PUT") {
      renames.push({ id: url.split("/").pop()!, name: JSON.parse(String(init.body)).name });
      return Promise.resolve(Response.json({ ok: true }));
    }
    if (url.endsWith("/api/place-memory")) return Promise.resolve(Response.json({ places: [PLACE_A, PLACE_B] }));
    throw new Error(`unstubbed fetch: ${url} (${init?.method ?? "GET"})`);
  }) as unknown as typeof fetch;
  return () => { globalThis.fetch = original; };
}

describe("PLACE-07 the Places section", () => {
  test("shows two places with their things and guesses", async () => {
    const restore = stubFetch([]);
    try {
      const { findAllByText } = renderWithQueryClient(<PlacesSection />);
      await findAllByText("Kitchen");
      await findAllByText("Study");
      expect((await findAllByText(/Last seen/)).length).toBe(2);
      await findAllByText("kettle · Fellow · Stagg");
      await findAllByText("Likely a kettle (Fellow Stagg)");
      await findAllByText("https://example.com/kettle");
    } finally { restore(); }
  });

  test("rename sends PUT with the new name", async () => {
    const actions: string[] = [];
    const renames: Array<{ id: string; name: string }> = [];
    const original = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/place-memory/") && init?.method === "PUT") {
        renames.push({ id: url.split("/").pop()!, name: JSON.parse(String(init.body)).name });
        return Promise.resolve(Response.json({ ok: true }));
      }
      if (url.endsWith("/api/place-memory")) return Promise.resolve(Response.json({ places: [PLACE_A, PLACE_B] }));
      throw new Error(`unstubbed fetch: ${url}`);
    }) as unknown as typeof fetch;
    try {
      const { findByRole } = renderWithQueryClient(<PlacesSection />);
      fireEvent.click(await findByRole("button", { name: "Rename Kitchen" }));
      const field = await findByRole("textbox");
      fireEvent.change(field, { target: { value: "Pantry" } });
      fireEvent.click(await findByRole("button", { name: "Save" }));
      await waitFor(() => expect(renames).toEqual([{ id: "place-a", name: "Pantry" }]));
      void actions;
    } finally { globalThis.fetch = original; }
  });

  test("forget thing, forget place and forget all each send DELETE only after confirming", async () => {
    const actions: string[] = [];
    const restore = stubFetch(actions);
    try {
      const { findByText, findByRole, findAllByRole } = renderWithQueryClient(<PlacesSection />);
      // Forget this thing: nothing yet, then confirm.
      await findByText("kettle · Fellow · Stagg");
      expect(actions).toEqual([]);
      fireEvent.click(await findByRole("button", { name: /Forget kettle/ }));
      fireEvent.click(await findByRole("button", { name: "Forget" }));
      await waitFor(() => expect(actions).toContain("forget-thing:thing-1"));
      // Forget this place (Kitchen): first click only arms it.
      const beforePlace = actions.length;
      fireEvent.click(await findByRole("button", { name: "Forget Kitchen" }));
      expect(actions.length).toBe(beforePlace);
      const confirms = await findAllByRole("button", { name: "Forget this place" });
      fireEvent.click(confirms[confirms.length - 1]!);
      await waitFor(() => expect(actions).toContain("forget-place:place-a"));
      // Forget all places below the list.
      const forgetAlls = await findAllByRole("button", { name: "Forget all places" });
      fireEvent.click(forgetAlls[forgetAlls.length - 1]!);
      const confirmAll = await findByRole("button", { name: "Forget all places" });
      fireEvent.click(confirmAll);
      await waitFor(() => expect(actions).toContain("forget-all"));
    } finally { restore(); }
  });

  test("shows the empty message when there are no places", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/place-memory")) return Promise.resolve(Response.json({ places: [] }));
      throw new Error(`unstubbed fetch: ${url}`);
    }) as unknown as typeof fetch;
    try {
      const { findByText } = renderWithQueryClient(<PlacesSection />);
      await findByText("No places yet. Set the robot down in a room and it looks around.");
    } finally { globalThis.fetch = original; }
  });
});