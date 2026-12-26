import { afterEach, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { ConnectedAccountsSettings } from "@/apps/settings/ConnectedAccounts";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

afterEach(cleanup);

const SECRET = "abcd-efgh-jklm-nopq";

type Account = Record<string, unknown>;

const account = (over: Account = {}): Account => ({
  id: "acct_icloud01", person_id: "person-abcdef", provider: "icloud", account: "sage@example.com",
  auth: "password", verbs: ["mail_read"], granted_scopes: ["imap"], status: "active",
  expires_at: null, last_checked_at: null, provenance: "user", hlc: "1:0:a", ...over,
});

interface Hub {
  accounts: Account[];
  linkError?: string;
  linked?: { body: Record<string, unknown> };
  oauthStarts?: Record<string, unknown>[];
}

/** Stubs /api/accounts and its write routes, and counts every call so a refetch is visible. */
function stubFetch(hub: Hub) {
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url}`);
    if (url === "/api/accounts" && method === "GET") return Promise.resolve(Response.json({ accounts: hub.accounts }));
    if (url === "/api/accounts" && method === "POST") {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      if (hub.linkError) return Promise.resolve(Response.json({ error: hub.linkError }, { status: 400 }));
      hub.linked = { body };
      return Promise.resolve(Response.json({ account: account() }));
    }
    if (url.endsWith("/oauth/start") && method === "POST") {
      hub.oauthStarts = [...(hub.oauthStarts ?? []), JSON.parse(String(init?.body)) as Record<string, unknown>];
      return Promise.resolve(Response.json({ url: "https://accounts.example.com/signin?state=abc", state: "abc" }));
    }
    if (method === "DELETE") return Promise.resolve(Response.json({ success: true }));
    throw new Error(`unstubbed fetch: ${method} ${url}`);
  }) as unknown as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

const mount = () => renderWithQueryClient(<ConnectedAccountsSettings person={{ id: "person-abcdef", role: "adult" }} />);
const click = async (element: HTMLElement | null) => { await act(async () => { fireEvent.click(element as HTMLElement); }); };
const type = async (element: HTMLElement | null, value: string) => { await act(async () => { fireEvent.change(element as HTMLElement, { target: { value } }); }); };

// A person opens the select with a press (the kit select reacts to pointer-down, not click).
const press = async (element: HTMLElement) => { await act(async () => { fireEvent.pointerDown(element, { button: 0, ctrlKey: false, pointerType: "mouse" }); fireEvent.click(element); }); };

async function chooseProvider(view: ReturnType<typeof mount>, name: string) {
  await press(view.getByRole("combobox", { name: "Provider" }));
  const option = await view.findByRole("option", { name });
  await act(async () => { fireEvent.pointerDown(option); fireEvent.pointerUp(option); fireEvent.click(option); });
}

test("the link form shows a Link account button", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = mock(() => Promise.resolve(Response.json({ accounts: [] }))) as unknown as typeof fetch;
  try {
    const view = renderWithQueryClient(<ConnectedAccountsSettings person={{ id: "person-abcdef", role: "adult" }} />);
    expect(await view.findByRole("button", { name: "Link account" })).toBeDefined();
  } finally { globalThis.fetch = original; }
});

test("iCloud defaults show the four app-password steps and no Connect button", async () => {
  const hub: Hub = { accounts: [] };
  const stub = stubFetch(hub);
  try {
    const view = mount();
    expect(await view.findAllByText("Sign in at account.apple.com.")).toHaveLength(1);
    expect(view.getAllByText("Open Sign-In and Security, then App-Specific Passwords.").length).toBe(1);
    expect(view.getAllByText("Make a new password named MaiPai.").length).toBe(1);
    expect(view.getAllByText(/It looks like abcd-efgh-ijkl-mnop/).length).toBe(1);
    expect(view.queryByRole("button", { name: "Connect Google" })).toBeNull();
    expect(view.queryByRole("button", { name: "Connect Microsoft" })).toBeNull();
    expect(view.getByRole("button", { name: "Link account" })).toBeTruthy();
  } finally { stub.restore(); }
});

test("typing an address and a secret posts the link once and empties the secret box", async () => {
  const hub: Hub = { accounts: [] };
  const stub = stubFetch(hub);
  try {
    const view = mount();
    await view.findByRole("button", { name: "Link account" });
    await type(view.getByLabelText("Address"), "sage@example.com");
    await type(document.getElementById("linked-secret"), SECRET);
    const postsBefore = stub.calls.filter((call) => call === "POST /api/accounts").length;
    await click(view.getByRole("button", { name: "Link account" }));
    expect(stub.calls.filter((call) => call === "POST /api/accounts").length).toBe(postsBefore + 1);
    expect(hub.linked!.body).toEqual({ provider: "icloud", account: "sage@example.com", secret: SECRET, verbs: ["mail_read"] });
    expect((document.getElementById("linked-secret") as HTMLInputElement).value).toBe("");
  } finally { stub.restore(); }
});

test("a hub refusal shows its own sentence and clears the secret", async () => {
  const hub: Hub = { accounts: [], linkError: "The sign-in did not work." };
  const stub = stubFetch(hub);
  try {
    const view = mount();
    await view.findByRole("button", { name: "Link account" });
    await type(view.getByLabelText("Address"), "sage@example.com");
    await type(document.getElementById("linked-secret"), SECRET);
    await click(view.getByRole("button", { name: "Link account" }));
    expect(await view.findByText("The sign-in did not work.")).toBeTruthy();
    expect((document.getElementById("linked-secret") as HTMLInputElement).value).toBe("");
  } finally { stub.restore(); }
});

test("Google shows Connect Google with no password field and starts the browser sign-in", async () => {
  const hub: Hub = { accounts: [] };
  const stub = stubFetch(hub);
  const opened: string[][] = [];
  const originalOpen = window.open;
  window.open = mock(((...args: unknown[]) => { opened.push(args.map(String)); return null; }) as typeof window.open);
  try {
    const view = mount();
    await view.findByRole("button", { name: "Link account" });
    await chooseProvider(view, "Google");
    expect(await view.findByRole("button", { name: "Connect Google" })).toBeTruthy();
    expect(document.getElementById("linked-secret")).toBeNull();
    await type(view.getByLabelText("Address"), "marlow@gmail.com");
    await click(view.getByRole("button", { name: "Connect Google" }));
    expect(stub.calls).toContain("POST /api/accounts/oauth/start");
    expect(hub.oauthStarts![0]).toEqual({ provider: "google", account: "marlow@gmail.com", verbs: ["mail_read"] });
    expect(opened[0]).toEqual(["https://accounts.example.com/signin?state=abc", "_blank", "noopener"]);
    expect(await view.findByText("Finish signing in in the new tab, then press Refresh list.")).toBeTruthy();
    expect(view.getByRole("button", { name: "Refresh list" })).toBeTruthy();
  } finally { window.open = originalOpen; stub.restore(); }
});

test("the verb switches default to Read mail only and the all-or-nothing note is on screen", async () => {
  const hub: Hub = { accounts: [] };
  const stub = stubFetch(hub);
  try {
    const view = mount();
    await view.findByRole("button", { name: "Link account" });
    const read = document.getElementById("linked-verb-mail_read") as HTMLButtonElement;
    expect(read.getAttribute("aria-checked")).toBe("true");
    for (const id of ["linked-verb-mail_send", "linked-verb-calendar_read", "linked-verb-calendar_write", "linked-verb-contacts_read", "linked-verb-contacts_write"]) {
      expect((document.getElementById(id) as HTMLButtonElement).getAttribute("aria-checked")).toBe("false");
    }
    expect(await view.findByText(/An app password and Google's mail permission are all or nothing/)).toBeTruthy();
  } finally { stub.restore(); }
});

test("the contacts switches post contacts_read and contacts_write when turned on", async () => {
  const hub: Hub = { accounts: [] };
  const stub = stubFetch(hub);
  try {
    const view = mount();
    await view.findByRole("button", { name: "Link account" });
    expect(await view.findByText("Read contacts")).toBeTruthy();
    expect(view.getByText("Change contacts")).toBeTruthy();
    await type(view.getByLabelText("Address"), "sage@example.com");
    await type(document.getElementById("linked-secret"), SECRET);
    await click(document.getElementById("linked-verb-contacts_read"));
    await click(document.getElementById("linked-verb-contacts_write"));
    await click(view.getByRole("button", { name: "Link account" }));
    expect(hub.linked!.body).toEqual({ provider: "icloud", account: "sage@example.com", secret: SECRET, verbs: ["mail_read", "contacts_read", "contacts_write"] });
  } finally { stub.restore(); }
});