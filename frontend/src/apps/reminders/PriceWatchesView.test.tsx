import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { PriceWatchesView } from "@/apps/reminders/PriceWatchesView";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

const originalFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = originalFetch; });

test("the first price read is shown and accepted by the person", async () => {
  const calls: string[] = [];
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${String(input)}`);
    return Promise.resolve(Response.json([{ id: "pwatch-abc123", url: "https://example.com/kettle", label: "Kettle", below: 30, currency: "USD", status: "confirming", price: 40, checked_at: "2026-12-16T09:00:00Z", error: null }]));
  }) as unknown as typeof fetch;
  const view = renderWithQueryClient(<PriceWatchesView />);
  fireEvent.click(await view.findByRole("button", { name: "That's the price" }));
  await waitFor(() => expect(calls.some((c) => c.includes("POST") && c.includes("/pwatch-abc123/confirm"))).toBe(true));
  expect(view.getByText(/Read USD 40/)).toBeDefined();
});
