// MODES-HOME-03: the "Modes" section under Settings > Stack > Models. The Stack owns each feature's mode; this lists the Stack's records
// (`/api/ai/stack/modes`) and offers the one action that fits: turn Max on, or release it. A feature with no Max switch says why beside a disabled button.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { AiFeatureModes } from "@/apps/settings/AiFeatureModes";

const realFetch = globalThis.fetch;
let rows: Array<Record<string, unknown>> = [];
let calls: Array<{ key: string; body: unknown }> = [];
let refusal: string | null = null;
let denied = false;

const mode = (over: Record<string, unknown> & { feature: string }) => ({
  modes: ["normal", "max"], mode: "normal", target: "normal", state: "stable", held_by: "none", since: 0, grace_ms: 180000, releases_at: null,
  pinned: false, pin: null, level: "standard", levels: ["standard", "max"], enforced: true, enforced_note: null,
  reason: null, max_available: true, max_unavailable_reason: null, ...over,
});

beforeEach(() => {
  rows = []; calls = []; refusal = null; denied = false;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(typeof input === "string" ? input : input.toString(), "http://localhost").pathname;
    const method = init?.method ?? "GET";
    calls.push({ key: `${method} ${path}`, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    if (denied) return Response.json({ error: "Admins only.", code: "forbidden" }, { status: 403 });
    if (method === "GET" && path === "/api/ai/stack/modes") return Response.json({ modes: rows });
    if (refusal && (method === "PUT" || method === "DELETE")) return Response.json({ error: refusal }, { status: 409 });
    if (method === "PUT" || method === "DELETE") return Response.json(rows[0]);
    return Response.json({ error: "unscripted", code: "unscripted" }, { status: 500 });
  }) as typeof fetch;
});
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

const open = () => renderWithQueryClient(<AiFeatureModes />);
const loaded = async (view: ReturnType<typeof open>) => { await waitFor(() => expect(calls.map((c) => c.key)).toContain("GET /api/ai/stack/modes")); return view; };

describe("the feature modes section", () => {
  test("lists each feature in plain words with where it stands", async () => {
    rows = [mode({ feature: "chat", mode: "max", level: "max", releases_at: Date.now() + 2 * 60_000 }), mode({ feature: "coding" }), mode({ feature: "pictures", levels: ["standard", "boost"], max_available: false, max_unavailable_reason: "No Max switch is built for this feature yet." })];
    const view = await loaded(open());
    const chat = await view.findByTestId("feature-mode-chat");
    expect(chat.textContent).toContain("Chat"); expect(chat.textContent).toContain("Max"); expect(chat.textContent).toContain("Ends in");
    expect((await view.findByTestId("feature-mode-coding")).textContent).toContain("Standard");
    expect((await view.findByTestId("feature-mode-pictures")).textContent).toContain("Pictures");
  });

  test("each row says Pinned or Automatic and shows its level", async () => {
    rows = [
      mode({ feature: "chat", level: "max", mode: "max", target: "max", pinned: true, pin: { level: "max", set_by: "p1", since: 0 } }),
      mode({ feature: "coding" }),
    ];
    const view = await loaded(open());
    const chat = await view.findByTestId("feature-mode-chat");
    expect(chat.textContent).toContain("Max"); expect(chat.textContent).toContain("Pinned"); expect(chat.textContent).toContain("Stays until released");
    const coding = await view.findByTestId("feature-mode-coding");
    expect(coding.textContent).toContain("Automatic"); expect(coding.textContent).toContain("Standard");
  });

  test("a pinned feature offers Release, which asks the Stack to release it", async () => {
    rows = [mode({ feature: "chat", level: "max", mode: "max", target: "max", pinned: true, pin: { level: "max", set_by: "p1", since: 0 } })];
    const view = await loaded(open());
    fireEvent.click(await view.findByRole("button", { name: "Release" }));
    await waitFor(() => expect(calls.some((c) => c.key === "DELETE /api/ai/stack/modes/chat")).toBe(true));
  });

  test("a feature with only Standard shows no level menu and says so", async () => {
    rows = [mode({ feature: "music", levels: ["standard"] })];
    const view = await loaded(open());
    const row = await view.findByTestId("feature-mode-music");
    expect(row.textContent).toContain("Standard only");
    expect(view.queryByRole("combobox")).toBeNull();
  });

  test("Release is off for an automatic feature at Standard", async () => {
    rows = [mode({ feature: "coding" })];
    const view = await loaded(open());
    expect((await view.findByRole("button", { name: "Release" }) as HTMLButtonElement).disabled).toBe(true);
  });

  test("a feature in automatic Max shows when it ends and can be released", async () => {
    rows = [mode({ feature: "chat", mode: "max", target: "max", level: "max", held_by: "person_1", releases_at: Date.now() + 60_000 })];
    const view = await loaded(open());
    expect((await view.findByTestId("feature-mode-chat")).textContent).toContain("Ends in");
    fireEvent.click(view.getByRole("button", { name: "Release" }));
    await waitFor(() => expect(calls.some((c) => c.key === "DELETE /api/ai/stack/modes/chat")).toBe(true));
  });

  test("a failed switch shows the Stack's sentence, and a refusal shows in an alert", async () => {
    rows = [mode({ feature: "chat", state: "failed", mode: "max", reason: "The big model did not answer." })];
    refusal = "Coding already holds Max. Release it first.";
    const view = await loaded(open());
    expect((await view.findByTestId("feature-mode-chat")).textContent).toContain("The big model did not answer.");
    fireEvent.click(view.getByRole("button", { name: "Release" }));
    expect((await view.findByRole("alert")).textContent).toContain("Coding already holds Max. Release it first.");
  });

  test("someone who may not see the modes gets no section at all", async () => {
    denied = true;
    const view = open();
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    expect(view.container.querySelector("[data-testid^='feature-mode-']")).toBeNull();
    expect(view.container.textContent).toBe("");
  });
});
