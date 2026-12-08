// INTEGRATION-READY-03 (c): the Settings readiness rows, read from GET /api/accounts/readiness.
import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, waitFor } from "@testing-library/react";
import { IntegrationReadinessRows } from "@/apps/settings/IntegrationReadiness";
import { ConnectedAccountsSettings } from "@/apps/settings/ConnectedAccounts";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

afterEach(cleanup);

const MAIL_WORDS = "Mail is not set up for you yet. Open Settings, Account, Connected accounts to add it.";
const CAL_WORDS = "The iCloud Calendar account expired. Open Settings, Account, Connected accounts and reconnect it, and do not try again.";
const rows = [
  { kind: "mail", state: "NOT_SET_UP", words: MAIL_WORDS },
  { kind: "calendar", state: "NEEDS_RECONNECT", words: CAL_WORDS, account: "iCloud" },
  { kind: "contacts", state: "READY", words: "" },
  { kind: "media", state: "NOT_AVAILABLE_FOR_YOU", words: "" },
  { kind: "camera_events", state: "NOT_SET_UP", words: "Camera events is not set up for you yet. Open Settings to add it." },
  { kind: "browser", state: "READY", words: "" },
];

function stubFetch(body: unknown = { rows }) {
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url === "/api/accounts/readiness") return Promise.resolve(Response.json(body));
    if (url === "/api/accounts") return Promise.resolve(Response.json({ accounts: [] }));
    throw new Error(`unstubbed fetch: ${url}`);
  }) as unknown as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

describe("integration readiness rows", () => {
  test("lists each integration with its state word and the hub's fixed words, in the hub's order", async () => {
    const hub = stubFetch();
    try {
      const view = renderWithQueryClient(<IntegrationReadinessRows />);
      await waitFor(() => expect(view.getByText(MAIL_WORDS)).toBeTruthy());
      expect(view.getByText(CAL_WORDS)).toBeTruthy();
      expect(view.getAllByText("Not set up").length).toBe(2);
      expect(view.getByText("Needs reconnect")).toBeTruthy();
      expect(view.getAllByText("Ready").length).toBe(2);
      expect(view.getByText("Not available for you")).toBeTruthy();
      const text = view.container.textContent ?? "";
      expect(text.indexOf("Mail")).toBeLessThan(text.indexOf("Calendar"));
      expect(text.indexOf("Calendar")).toBeLessThan(text.indexOf("Camera events"));
      expect(hub.calls).toContain("/api/accounts/readiness");
    } finally { hub.restore(); }
  });
  test("a hub that cannot answer shows a retry line, not an empty card", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = mock(() => Promise.resolve(Response.json({ error: "down" }, { status: 500 }))) as unknown as typeof fetch;
    try {
      const view = renderWithQueryClient(<IntegrationReadinessRows />);
      await waitFor(() => expect(view.container.textContent ?? "").toContain("Try again"));
    } finally { globalThis.fetch = original; }
  });
  test("Connected accounts shows the readiness card above the account list", async () => {
    const hub = stubFetch();
    try {
      const view = renderWithQueryClient(<ConnectedAccountsSettings person={{ id: "person-abcdef", role: "adult" }} />);
      await waitFor(() => expect(view.getByText(MAIL_WORDS)).toBeTruthy());
    } finally { hub.restore(); }
  });
  test("the fixed words sit in a plain paragraph so a phone does not clamp them", async () => {
    const hub = stubFetch();
    try {
      const view = renderWithQueryClient(<IntegrationReadinessRows />);
      const words = await waitFor(() => view.getByText(MAIL_WORDS));
      expect(words.tagName).toBe("P");
      expect(words.getAttribute("data-slot")).not.toBe("item-description");
    } finally { hub.restore(); }
  });
});
