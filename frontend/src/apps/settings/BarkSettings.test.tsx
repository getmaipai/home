import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { BarkSettings } from "./BarkSettings";

afterEach(() => { cleanup(); });
test("offers password inputs, explains AES-256 and sends a test to the signed-in person", async () => {
  const calls: string[] = [];
  const previous = globalThis.fetch;
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input); calls.push(path);
    if (path.includes("/api/settings?") && path.includes("household")) return Promise.resolve(Response.json([{ key: "notifications.bark.server", value: "http://bark.example.com" }]));
    if (path.includes("/api/settings?")) return Promise.resolve(Response.json([{ key: "notifications.bark.device_key", isSet: true }, { key: "notifications.bark.encryption_key", isSet: true }]));
    if (path.endsWith("/bark/test")) return Promise.resolve(Response.json({ sent: true }));
    if (init?.method === "PUT") return Promise.resolve(Response.json({ key: "saved" }));
    return Promise.resolve(Response.json([]));
  }) as unknown as typeof fetch;
  try {
    const view = renderWithQueryClient(<BarkSettings personId="person-test" canSetServer />);
    await waitFor(() => expect(view.getByLabelText("Bark device key")).toBeTruthy());
    expect((view.getByLabelText("Bark device key") as HTMLInputElement).type).toBe("password");
    expect((view.getByLabelText("Bark encryption key") as HTMLInputElement).type).toBe("password");
    expect(view.getByText(/AES-256 and CBC/i)).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Send test" }));
    await waitFor(() => expect(view.getByRole("status").textContent).toContain("Test push sent"));
    expect(calls.some((path) => path.endsWith("/bark/test"))).toBe(true);
  } finally { globalThis.fetch = previous; }
});
