import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { ConnectedAccountsSettings } from "@/apps/settings/ConnectedAccounts";
import { providerName, statusLine } from "@/apps/settings/accountsApi";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

afterEach(cleanup);

// The saved secret never comes back from the hub, so this string must never reach the screen.
const SECRET = "abcd-efgh-jklm-nopq";

type Account = Record<string, unknown>;

const account = (over: Account = {}): Account => ({
  id: "acct_icloud01", person_id: "person-abcdef", provider: "icloud", account: "sage@example.com",
  auth: "password", verbs: ["mail_read", "calendar_write"], granted_scopes: ["imap"], status: "active",
  expires_at: null, last_checked_at: null, provenance: "user", hlc: "1:0:a", ...over,
});

interface Hub {
  accounts: Account[];
  replaceError?: string;
  replaced?: { id: string; secret: string };
}

/** Stubs /api/accounts write routes and counts every call so a refetch is visible. */
function stubFetch(hub: Hub) {
  const calls: string[] = [];
  const patches: { url: string; body: { verbs: string[] } }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url}`);
    if (url === "/api/accounts" && method === "GET") return Promise.resolve(Response.json({ accounts: hub.accounts }));
    if (url === "/api/accounts/readiness") return Promise.resolve(Response.json({ rows: [] }));
    if (url.endsWith("/replace") && method === "POST") {
      const body = JSON.parse(String(init?.body)) as { secret: string };
      if (hub.replaceError) return Promise.resolve(Response.json({ error: hub.replaceError }, { status: 400 }));
      hub.replaced = { id: url.split("/")[3]!, secret: body.secret };
      return Promise.resolve(Response.json({ account: account() }));
    }
    if (method === "PATCH") {
      const body = JSON.parse(String(init?.body)) as { verbs: string[] };
      patches.push({ url, body });
      hub.accounts = hub.accounts.map((item) => item.id === url.split("/")[3] ? { ...item, verbs: body.verbs } : item);
      return Promise.resolve(Response.json({ account: account({ verbs: body.verbs }) }));
    }
    if (method === "DELETE") return Promise.resolve(Response.json({ success: true }));
    throw new Error(`unstubbed fetch: ${method} ${url}`);
  }) as unknown as typeof fetch;
  return { calls, patches, restore: () => { globalThis.fetch = original; } };
}

const mount = () => renderWithQueryClient(<ConnectedAccountsSettings person={{ id: "person-abcdef", role: "adult" }} />);
const click = async (element: HTMLElement | null) => { await act(async () => { fireEvent.click(element as HTMLElement); }); };
const alertBox = () => within(document.body.querySelector('[role="alertdialog"]') as HTMLElement);

describe("provider names and status words", () => {
  test("providers and states read plainly", () => {
    expect(providerName("icloud")).toBe("iCloud");
    expect(providerName("imap")).toBe("Other mail server");
    expect(statusLine("failing")).toBe("Sign-in failed");
  });
});

describe("connected accounts settings", () => {
  test("lists each account with its provider and state, and shows no secret", async () => {
    const hub: Hub = { accounts: [account(), account({ id: "acct_gmail01", person_id: "person-abcdef", provider: "google", account: "marlow@gmail.com", auth: "oauth", verbs: ["mail_read", "mail_send"], status: "active" })] };
    const stub = stubFetch(hub);
    try {
      const view = mount();
      expect(await view.findByText("sage@example.com")).toBeTruthy();
      expect((await view.findAllByText(/marlow@gmail.com/)).length).toBeGreaterThan(0);
      expect(view.getAllByText(/iCloud/).length).toBeGreaterThan(0);
      expect(view.getAllByText(/Google/).length).toBeGreaterThan(0);
      expect(view.getAllByText("Connected").length).toBe(2);
      expect(document.body.textContent).not.toContain(SECRET);
      expect(document.body.textContent).not.toContain("hunter2");
    } finally { stub.restore(); }
  });

  test("a revoked account is not listed", async () => {
    const hub: Hub = { accounts: [account(), account({ id: "acct_imap01", person_id: "person-abcdef", provider: "imap", account: "nova@example.com", status: "revoked" })] };
    const stub = stubFetch(hub);
    try {
      const view = mount();
      expect(await view.findByText("sage@example.com")).toBeTruthy();
      expect(document.body.textContent).not.toContain("nova@example.com");
    } finally { stub.restore(); }
  });

  test("Disconnect asks first, then sends DELETE and refetches the list", async () => {
    const hub: Hub = { accounts: [account()] };
    const stub = stubFetch(hub);
    try {
      const view = mount();
      await view.findByText("sage@example.com");
      await click(view.getByRole("button", { name: "Disconnect" }));
      expect(await view.findByText(/remove MaiPai/)).toBeTruthy();
      expect(stub.calls.some((call) => call.startsWith("DELETE"))).toBe(false);
      const getsBefore = stub.calls.filter((call) => call === "GET /api/accounts").length;
      await click(alertBox().getByRole("button", { name: "Disconnect" }));
      await waitFor(() => expect(stub.calls).toContain("DELETE /api/accounts/acct_icloud01"));
      await waitFor(() => expect(stub.calls.filter((call) => call === "GET /api/accounts").length).toBeGreaterThan(getsBefore));
    } finally { stub.restore(); }
  });

  test("turning on a password account calendar switch patches the new verbs", async () => {
    const hub: Hub = { accounts: [account({ verbs: ["mail_read"] })] };
    const stub = stubFetch(hub);
    try {
      const view = mount();
      await view.findByText("sage@example.com");
      await click(view.container.querySelector("#account-acct_icloud01-verb-calendar_write"));
      await waitFor(() => expect(stub.calls).toContain("PATCH /api/accounts/acct_icloud01"));
      expect(stub.patches).toEqual([{ url: "/api/accounts/acct_icloud01", body: { verbs: ["mail_read", "calendar_write"] } }]);
      expect(hub.accounts[0]?.verbs).toEqual(["mail_read", "calendar_write"]);
    } finally { stub.restore(); }
  });

  test("Replace password posts the typed value, and a hub refusal stays on screen", async () => {
    const hub: Hub = { accounts: [account()], replaceError: "The sign-in did not work. Check the address and the app password, then try again." };
    const stub = stubFetch(hub);
    try {
      const view = mount();
      await click(await view.findByRole("button", { name: "Replace password" }));
      fireEvent.change(await view.findByLabelText("Password"), { target: { value: SECRET } });
      await click(view.getByRole("button", { name: "Save password" }));
      expect(await view.findByText(hub.replaceError!)).toBeTruthy();
      expect(stub.calls).toContain("POST /api/accounts/acct_icloud01/replace");
      // The typed secret stays in the box while the question is open and is never printed as text.
      expect((view.getByLabelText("Password") as HTMLInputElement).type).toBe("password");
      expect(within(document.body.querySelector('[role="dialog"]') as HTMLElement).queryByText(SECRET)).toBeNull();
    } finally { stub.restore(); }
  });

  test("a failing row says the sign-in failed and what to do next", async () => {
    const hub: Hub = { accounts: [account({ status: "failing" })] };
    const stub = stubFetch(hub);
    try {
      const view = mount();
      expect(await view.findByText("Sign-in failed")).toBeTruthy();
      expect(await view.findByText("Replace the password to link it again.")).toBeTruthy();
    } finally { stub.restore(); }
  });
});

test("the link form stub fails until run D2", async () => {
  const { PROVIDERS, providerInfo } = await import("@/apps/settings/accountsApi");
  expect(Object.keys(PROVIDERS).sort()).toEqual(["google", "icloud", "imap", "microsoft"]);
  expect(providerInfo("icloud").steps.length).toBe(4);
  expect(providerInfo("google").auth).toBe("oauth");
});
