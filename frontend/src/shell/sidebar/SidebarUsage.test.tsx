import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { act } from "@testing-library/react";
import { SidebarUsage } from "@/shell/sidebar/SidebarUsage";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

afterEach(cleanup);

/** The hub's answers (each outside worker's options route carries its limit windows); nothing else draws a meter. */
const limits = (windows: { window: string; label: string; used_percent: number }[]) => ({ state: "ready", line: null, models: [], efforts: [], current: { model: null, effort: null }, limits: { windows, exhausted: false } });
async function renderUsage(codingOn: boolean, reported = true) {
  const view = renderWithQueryClient(<MemoryRouter><SidebarUsage codingOn={codingOn} /></MemoryRouter>);
  if (reported) await act(async () => {
    view.queryClient.setQueryData(["code-worker-options", "claude-code"], limits([{ window: "weekly", label: "Weekly limit", used_percent: 23 }]));
    view.queryClient.setQueryData(["code-worker-options", "codex"], limits([{ window: "5 hour", label: "5-hour window", used_percent: 41 }, { window: "weekly", label: "Weekly limit", used_percent: 18 }]));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return view;
}

const rowFor = (container: HTMLElement, name: string) => Array.from(container.querySelectorAll('[data-slot="sidebar-usage-row"]')).find((r) => r.firstElementChild!.textContent === name)!;
const figureOf = (row: Element) => row.lastElementChild!.textContent;

const barRows = (container: HTMLElement) => Array.from(container.querySelectorAll('[data-slot="sidebar-usage-row"]')).map((r) => [r.firstElementChild!.textContent, figureOf(r)]);

test("one bar per connected subscription, stacked: the 5 hour limit, or the weekly one when that is all it reports", async () => {
  const view = await renderUsage(true);
  expect(barRows(view.container)).toEqual([["Claude Code", "23% weekly"], ["Codex", "41% 5 hour"]]);
  expect(view.container.textContent).not.toContain("Local coder");
});

test("each row stays one line", async () => {
  const view = await renderUsage(true);
  expect(Array.from(rowFor(view.container, "Codex").children).map((c) => c.tagName)).toEqual(["SPAN", "DIV", "SPAN"]);
});

test("a connected subscription that has reported nothing yet keeps its row, with a dash and no bar", async () => {
  const view = renderWithQueryClient(<MemoryRouter><SidebarUsage /></MemoryRouter>);
  await act(async () => {
    view.queryClient.setQueryData(["code-worker-options", "claude-code"], limits([]));
    view.queryClient.setQueryData(["code-worker-options", "codex"], limits([{ window: "5 hour", label: "5-hour window", used_percent: 41 }]));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(barRows(view.container)).toEqual([["Claude Code", "–"], ["Codex", "41% 5 hour"]]);
  expect(rowFor(view.container, "Claude Code").querySelector('[data-slot="progress-indicator"]')).toBeNull();
});

async function openCard(view: Awaited<ReturnType<typeof renderUsage>>) {
  const row = view.container.querySelector('[data-slot="sidebar-usage-trigger"]')!;
  await act(async () => { fireEvent.pointerDown(row, { pointerType: "touch" }); fireEvent.mouseDown(row); fireEvent.pointerUp(row, { pointerType: "touch" }); fireEvent.mouseUp(row); fireEvent.click(row, { detail: 1 }); });
  return waitFor(() => { const el = document.querySelector('[data-slot="sidebar-usage-card"]'); if (!el) throw new Error("no card"); return el; });
}
const figures = (card: Element, id: string) => card.querySelector(`[data-worker="${id}"] [data-slot="usage-figure"]`)!.textContent;

test("the card lists every set-up subscription with one split bar for both limits, a dash where none is reported", async () => {
  const view = await renderUsage(true);
  const card = await openCard(view);
  expect(card.textContent).toContain("Usage5h · week");
  expect(figures(card, "claude-code")).toBe("– · 23%");
  expect(figures(card, "codex")).toBe("41 · 18%");
  expect(card.querySelector('[data-worker="claude-code"] [data-slot="usage-name"]')!.className).not.toContain("truncate");
  // One fixed name column, so every bar starts at the same x.
  for (const id of ["claude-code", "codex"]) expect(card.querySelector(`[data-worker="${id}"] [data-slot="usage-name"]`)!.className).toContain("w-24 flex-none");
  expect(card.querySelectorAll('[data-worker="codex"] [data-slot="split-progress"]').length).toBe(1);
  expect(card.querySelectorAll('[data-worker="codex"] [data-slot="split-progress-half"]').length).toBe(2);
});

test("a provider row opens its details: name, each limit, manage link", async () => {
  const view = await renderUsage(true);
  const card = await openCard(view);
  const row = card.querySelector('[data-worker="claude-code"]')!;
  await act(async () => { fireEvent.click(row); });
  const panel = await waitFor(() => { const el = document.querySelector('[data-slot="usage-details"]'); if (!el) throw new Error("no panel"); return el; });
  expect(panel.textContent).toContain("Claude Code");
  expect(panel.textContent).toContain("5 hour limitNot reported");
  expect(panel.querySelector('[data-slot="progress-label"]')!.textContent).toBe("Weekly limit");
  expect(panel.querySelector('[data-slot="progress-value"]')!.textContent).toBe("23% used");
  expect(panel.querySelector('a[href="/settings/agent-accounts"]')!.textContent).toContain("Manage usage");
});

test("the meter turns warning at 80% and destructive at 100%", async () => {
  const view = renderWithQueryClient(<MemoryRouter><SidebarUsage /></MemoryRouter>);
  await act(async () => {
    view.queryClient.setQueryData(["code-worker-options", "codex"], limits([{ window: "5 hour", label: "5-hour window", used_percent: 100 }, { window: "weekly", label: "Weekly limit", used_percent: 80 }]));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(rowFor(view.container, "Codex").querySelector('[data-slot="progress-indicator"]')!.getAttribute("data-tone")).toBe("destructive");
  const card = await openCard(view as never);
  expect(Array.from(card.querySelectorAll('[data-slot="progress-indicator"]')).map((e) => e.getAttribute("data-tone"))).toEqual(["destructive", "warning"]);
});

test("caption size, and a worker's name is never cut", async () => {
  const view = await renderUsage(true);
  const block = view.container.querySelector('[data-slot="sidebar-usage"]')!;
  expect(block.className).toContain("text-supporting");
  expect(block.className).not.toContain("text-caption");
  for (const name of ["Codex"]) {
    const label = rowFor(view.container, name).firstElementChild!;
    expect(label.className).not.toContain("truncate");
    expect(label.className).toContain("whitespace-nowrap");
  }
});

test("coding off: no usage block", async () => {
  const view = await renderUsage(false);
  expect(view.container.querySelector('[data-slot="sidebar-usage"]')).toBeNull();
});

test("the hub reports no limit: the block draws nothing, no fixture figure", async () => {
  const view = await renderUsage(true, false);
  expect(view.container.querySelector('[data-slot="sidebar-usage"]')).toBeNull();
  expect(view.container.textContent).not.toMatch(/%|\$/);
});


test("sits flush in the column's footer: no line or indent of its own", async () => {
  const view = await renderUsage(true);
  const classes = view.container.querySelector('[data-slot="sidebar-usage"]')!.className.split(" ");
  expect(classes).not.toContain("border-t");
  expect(classes).not.toContain("px-3");
});

/** An API key has no 5 hour or weekly limit: its row carries only what Home recorded, and says it is paid per use. */
async function renderKeys(agents: unknown[], used: unknown[]) {
  const original = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" ? input : input.toString(), "http://hub.example.com");
    if (url.pathname === "/api/code/accounts") return Promise.resolve(Response.json({ allowed: true, agents }));
    if (url.pathname === "/api/code/accounts/usage") return Promise.resolve(Response.json({ totals: {}, agents: used }));
    return Promise.resolve(Response.json({ error: "Not connected." }, { status: 403 }));
  }) as unknown as typeof fetch;
  const view = renderWithQueryClient(<MemoryRouter><SidebarUsage personId="person-abc123" /></MemoryRouter>);
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
  globalThis.fetch = original;
  return view;
}
const key = (id: string, state = "ready") => ({ id, kind: "api_key", state });
const tokens = (agent: string, input: number, output: number) => ({ agent, input_tokens: input, output_tokens: output, cached_tokens: 0, cost_usd: null });

test("a saved API key has its own row: pay per use and the tokens recorded, with no bar", async () => {
  const view = await renderKeys([key("claude_api"), key("openai_api", "not_set_up")], [tokens("claude_api", 11_000, 1_400), tokens("codex", 5, 5)]);
  const row = view.container.querySelector('[data-api="claude-api"]')!;
  expect(row.textContent).toBe("Claude APIPay per use12K tokens, last 7 days");
  expect(row.querySelector('[data-slot="progress-indicator"]')).toBeNull();
  expect(view.container.querySelectorAll('[data-slot="sidebar-usage-api"]').length).toBe(1);
  const card = await openCard(view);
  expect(card.querySelector('[data-worker="claude-api"]')!.textContent).toContain("12K tokens, last 7 days");
});

test("a key with nothing recorded says so, never a number", async () => {
  const view = await renderKeys([key("openai_api")], []);
  expect(view.container.querySelector('[data-api="openai-api"]')!.textContent).toBe("OpenAI APIPay per useNothing recorded in the last 7 days");
  expect((await openCard(view)).querySelector('[data-worker="openai-api"]')!.textContent).toContain("Nothing recorded in the last 7 days");
});

test("no key and no subscription: nothing drawn", async () => {
  const view = await renderKeys([key("claude_api", "not_set_up")], []);
  expect(view.container.querySelector('[data-slot="sidebar-usage"]')).toBeNull();
});
