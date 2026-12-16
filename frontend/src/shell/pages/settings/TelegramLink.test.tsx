import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent } from "@testing-library/react";
import { TelegramLink } from "@/shell/pages/settings/TelegramLink";
import { renderWithQueryClient } from "../../../../tests/renderWithQueryClient";

const originalFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = originalFetch; });

test("shows the one-time code to send to the bot", async () => {
  globalThis.fetch = mock((input: RequestInfo | URL) => Promise.resolve(Response.json(String(input).includes("/code") ? { code: "ABC234", expires_at: "2026-12-16T09:10:00Z" } : { available: true, linked: false }))) as unknown as typeof fetch;
  const view = renderWithQueryClient(<TelegramLink />);
  fireEvent.click(await view.findByRole("button", { name: "Get a code" }));
  expect((await view.findByRole("status")).textContent).toContain("/pair ABC234");
});
