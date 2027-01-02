import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { AgentAccountsSettings } from "@/apps/settings/AgentAccounts";
import { AgentUsageSettings } from "@/apps/settings/AgentUsage";
import { AGENT_ACCOUNTS } from "@/apps/settings/agentList";
import { settingsArea } from "@/shell/pages/settings/settingsAreas";
import { visibleGroups, visiblePages, type SettingsViewer } from "@maipai/ui/src/settings/settingsAudience";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

const realFetch = globalThis.fetch;
const sum = (agent: string, tokens: number, cost: number | null) => ({ agent, input_tokens: tokens, output_tokens: 0, cached_tokens: 0, cost_usd: cost });
const window_ = (used_percent: number) => ({ used_percent, resets_at: "2030-01-07T09:00:00.000Z" });
beforeEach(() => {
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://hub.test");
    if (url.pathname === "/api/code/accounts") return Promise.resolve(Response.json({ allowed: true, agents: [
      { id: "claude_code", kind: "login", state: "ready" }, { id: "codex", kind: "login", state: "ready" }, { id: "claude_api", kind: "api_key", state: "not_set_up" },
    ] }));
    if (url.pathname.endsWith("/usage")) return Promise.resolve(Response.json({ totals: sum("", 0, null), agents: [sum("local", 1000, null), sum("claude_code", 500, 0.5), sum("codex", 200, null)] }));
    if (url.pathname.endsWith("/limits")) return Promise.resolve(Response.json({ claude_code: { five_hour: null, seven_day: window_(23) }, codex: { windows: [{ ...window_(41), window_minutes: 300 }, { ...window_(18), window_minutes: 10_080 }] } }));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

const sage = { id: "p-sage", display_name: "Sage", role: "adult" } as never;
const open = (node: React.ReactNode) => renderWithQueryClient(<MemoryRouter>{node}</MemoryRouter>);

describe("Accounts page (states from the hub, no credentials)", () => {
  const titles = (view: ReturnType<typeof open>) => [...view.container.querySelectorAll<HTMLElement>("[data-agent] [data-slot=item-title]")].map((el) => el.textContent);
  const agentRow = (view: ReturnType<typeof open>, id: string) => view.container.querySelector<HTMLElement>(`[data-agent="${id}"]`)!;

  test("one card, one row per agent: one line saying where the work goes, status on the right", async () => {
    const view = open(<AgentAccountsSettings person={sage} />);
    await waitFor(() => expect(view.getAllByText("Connected").length).toBe(2));
    expect(view.container.querySelectorAll('[data-slot="item-group"]').length).toBe(1);
    expect(titles(view)).toEqual(["Local coder", "Claude Code", "Codex", "Claude API", "Anthropic API key"]);
    for (const [id, text] of [["local", "Stays in your home"], ["claude-code", "Work goes to Anthropic"], ["codex", "Work goes to OpenAI"]] as const) {
      const row = agentRow(view, id);
      expect([...row.querySelectorAll('[data-slot="item-description"]')].map((el) => el.textContent)).toEqual([text]);
    }
    expect(within(agentRow(view, "local")).getByText("Ready")).toBeTruthy();
    expect([...view.container.querySelectorAll("input, textarea")].map((el) => el.id)).toEqual(["claude-api-key"]); // the one thing typed here
  });

  test("the key is typed, sent once, and the box is empty afterwards", async () => {
    const sent: { url: string; method: string; body: string }[] = [];
    const inner = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "PUT") sent.push({ url: String(input), method: init.method, body: String(init.body) });
      return inner(input, init);
    }) as unknown as typeof fetch;
    const view = open(<AgentAccountsSettings person={sage} />);
    const box = await waitFor(() => view.getByLabelText("Anthropic API key") as HTMLInputElement);
    expect(box.type).toBe("password");
    fireEvent.change(box, { target: { value: "sk-ant-typed-by-sage" } });
    fireEvent.click(view.getByRole("button", { name: "Save key" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.url).toContain("/api/code/accounts/anthropic/key");
    expect(JSON.parse(sent[0]!.body)).toEqual({ key: "sk-ant-typed-by-sage" });
    expect(box.value).toBe("");
    expect(view.container.innerHTML).not.toContain("sk-ant-typed-by-sage");
  });

  test("a Claude API key that is already set up keeps its row", async () => {
    globalThis.fetch = mock(() => Promise.resolve(Response.json({ allowed: true, agents: [{ id: "claude_api", kind: "api_key", state: "ready" }] }))) as unknown as typeof fetch;
    const view = open(<AgentAccountsSettings person={sage} />);
    await waitFor(() => expect(within(agentRow(view, "claude-api")).getByText("Connected")).toBeTruthy());
    expect(within(agentRow(view, "claude-api")).getByText("Work goes to Anthropic")).toBeTruthy();
  });

  test("a saved key whose switch is off says so, not Connected", async () => {
    globalThis.fetch = mock(() => Promise.resolve(Response.json({ allowed: true, agents: [{ id: "claude_api", kind: "api_key", state: "ready", turned_off: true }] }))) as unknown as typeof fetch;
    const view = open(<AgentAccountsSettings person={sage} />);
    await waitFor(() => expect(within(agentRow(view, "claude-api")).getByText("Turned off")).toBeTruthy());
    expect(within(agentRow(view, "claude-api")).queryByText("Connected")).toBeNull();
    expect(within(agentRow(view, "claude-api")).getByText("Turn it on under AI and media, Coding, Outside agents.")).toBeTruthy();
    expect(within(agentRow(view, "claude-api")).getByRole("button", { name: "Remove key" })).toBeTruthy();
  });

  test("no brand marks: only generic glyphs and written names", () => {
    const view = open(<AgentAccountsSettings person={sage} />);
    expect(view.container.querySelector("img")).toBeNull();
    for (const account of AGENT_ACCOUNTS) expect(account.glyph).toMatch(/^[a-z-]+$/);
  });
});

describe("Connect Codex (PREP-34)", () => {
  let signIn = "not_set_up";
  let calls: string[] = [];
  const view_ = (state: string) => ({ state, url: state === "waiting" ? "https://auth.example.com/device" : null, code: state === "waiting" ? "ABCD-12345" : null, expires_at: null, message: state === "failed" ? "That program is not installed on this home yet." : state === "timed_out" ? "The code expired. Tap Connect to get a new one." : null, command: null });
  const hub = (answer: string) => {
    calls = [];
    globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://hub.test");
      const method = init?.method ?? "GET";
      calls.push(`${method} ${url.pathname}`);
      if (url.pathname === "/api/code/accounts") return Promise.resolve(Response.json({ allowed: true, agents: [{ id: "codex", kind: "login", state: signIn }] }));
      if (url.pathname === "/api/code/accounts/codex/connect") {
        if (method === "DELETE") { signIn = "not_set_up"; return Promise.resolve(Response.json({ id: "codex", kind: "login", state: signIn })); }
        if (method === "POST") return Promise.resolve(Response.json(view_(answer)));
        return Promise.resolve(Response.json(view_("idle")));
      }
      return Promise.resolve(Response.json({}));
    }) as unknown as typeof fetch;
  };
  const row = (v: ReturnType<typeof open>) => within(v.container.querySelector<HTMLElement>('[data-agent="codex"]')!);

  const box = (v: ReturnType<typeof open>) => v.container.querySelector<HTMLElement>('[data-slot="agent-sign-in"]');
  const start = async (answer: string) => {
    signIn = "not_set_up"; hub(answer);
    const v = open(<AgentAccountsSettings person={sage} />);
    await waitFor(() => expect(row(v).getByRole("button", { name: "Connect" })).toBeTruthy());
    fireEvent.click(row(v).getByRole("button", { name: "Connect" }));
    return v;
  };

  test("Connect shows the two steps, the code and the sign-in button in a box inside the Codex row", async () => {
    const v = await start("waiting");
    const link = (await v.findByRole("link", { name: "Open sign-in page" })) as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("https://auth.example.com/device");
    expect(link.getAttribute("target")).toBe("_blank");
    const inset = within(box(v)!);
    expect(inset.getByText("1. Copy your code")).toBeTruthy();
    expect(inset.getByText("ABCD-12345").className).toContain("font-mono");
    expect(inset.getByRole("button", { name: "Copy" })).toBeTruthy();
    expect(inset.getByText("2. Sign in to ChatGPT and paste it")).toBeTruthy();
    expect(inset.getByText("Waiting for you. This updates by itself.")).toBeTruthy();
    expect(row(v).getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(inset.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(calls).toContain("POST /api/code/accounts/codex/connect");
    expect(box(v)!.querySelector("input, textarea")).toBeNull(); // Codex shows a code; nothing is typed into its box
  });

  test("Copy puts the code on the clipboard and says so", async () => {
    const written: string[] = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { written.push(text); } } });
    const v = await start("waiting");
    fireEvent.click(await v.findByRole("button", { name: "Copy" }));
    expect(await v.findByRole("button", { name: "Copied" })).toBeTruthy();
    expect(written).toEqual(["ABCD-12345"]);
  });

  test("Copy that the browser refuses says what to do", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => { throw new Error("no"); } } });
    const v = await start("waiting");
    fireEvent.click(await v.findByRole("button", { name: "Copy" }));
    expect(await v.findByText(/Copy is not available in this browser/)).toBeTruthy();
  });

  test("a refusal says what to do, in the same box", async () => {
    signIn = "not_installed"; hub("failed");
    const v = open(<AgentAccountsSettings person={sage} />);
    await waitFor(() => expect(row(v).getByRole("button", { name: "Connect" })).toBeTruthy());
    fireEvent.click(row(v).getByRole("button", { name: "Connect" }));
    await v.findByText(/not installed on this home yet/);
    expect(within(box(v)!).getByText(/not installed on this home yet/)).toBeTruthy();
    expect(row(v).getByRole("button", { name: "Connect" })).toBeTruthy();
  });

  test("an expired code says so in the same box", async () => {
    const v = await start("timed_out");
    expect(await v.findByText("The code expired. Tap Connect to get a new one.")).toBeTruthy();
    expect(within(box(v)!).getByText(/code expired/)).toBeTruthy();
  });

  test("Cancel stops the attempt", async () => {
    const v = await start("waiting");
    fireEvent.click(await v.findByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(calls).toContain("POST /api/code/accounts/codex/connect/cancel"));
  });

  test("a connected account says Connected and can Disconnect", async () => {
    signIn = "ready"; hub("idle");
    const v = open(<AgentAccountsSettings person={sage} />);
    await waitFor(() => expect(row(v).getByText("Connected")).toBeTruthy());
    fireEvent.click(row(v).getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(row(v).getByRole("button", { name: "Connect" })).toBeTruthy());
    expect(calls).toContain("DELETE /api/code/accounts/codex/connect");
  });
});

describe("Usage page (recorded by the hub)", () => {
  test("shows tokens per agent for the week and a meter only where the agent reports a limit", async () => {
    const view = open(<AgentUsageSettings person={sage} />);
    expect((await view.findAllByRole("region")).length).toBe(AGENT_ACCOUNTS.length);
    const meters = (name: string) => within(view.getByRole("region", { name })).queryAllByRole("progressbar");
    await waitFor(() => expect(meters("Claude Code").length).toBe(1));
    expect(meters("Codex").length).toBe(2);
    expect(meters("Local coder").length).toBe(0);
    expect(meters("Claude API").length).toBe(0);
  });

  test("each agent card is one padded block: chart, cost and meters sit in the card's content, the intro stays above the cards", async () => {
    const view = open(<AgentUsageSettings person={sage} />);
    await view.findAllByRole("progressbar");
    for (const name of ["Claude Code", "Codex"]) {
      const card = view.getByRole("region", { name });
      const content = card.querySelector('[data-slot="card-content"]');
      expect(content).toBeTruthy();
      for (const meter of within(card).queryAllByRole("progressbar")) expect(content!.contains(meter)).toBe(true);
    }
    const intro = view.getByText(/What each coding agent used this week/);
    expect(intro.closest('[data-slot="card"]')).toBeNull();
    expect(view.container.querySelector('[data-slot="agent-usage"]')?.className).toMatch(/\bgap-/);
  });

  test("cost shows only where an agent reports it, and a missing agent says it is not set up", async () => {
    globalThis.fetch = ((original) => mock((input: RequestInfo | URL) => String(input).includes("/usage") ? Promise.resolve(Response.json({ agents: [sum("claude_code", 500, 0.5)] })) : original(input)) as unknown as typeof fetch)(globalThis.fetch);
    const view = open(<AgentUsageSettings person={sage} />);
    await view.findByText(/not set up/i);
    expect(within(view.getByRole("region", { name: "Claude Code" })).getByText(/\$\d/)).toBeTruthy();
    expect(within(view.getByRole("region", { name: "Local coder" })).queryByText(/\$\d/)).toBeNull();
    expect(within(view.getByRole("region", { name: "Claude API" })).getByText(/not set up/i)).toBeTruthy();
  });
});

describe("registration", () => {
  const area = settingsArea("settings")!;
  const viewer = (role: SettingsViewer["role"], band: SettingsViewer["band"], capabilities: string[] = []): SettingsViewer => ({ role, band, capabilities });
  const account = () => area.sections.find((section) => section.id === "account")!;
  const pageIds = (v: SettingsViewer) => visibleGroups(area, v).flatMap((group) => group.sections).filter((section) => section.id === "account").flatMap((section) => visiblePages(section, v).map((page) => page.id));

  test("Accounts and Usage are views of the central area", () => {
    const accounts = account().pages!.find((page) => page.id === "agent-accounts")!;
    const usage = account().pages!.find((page) => page.id === "agent-usage")!;
    expect(accounts.label).toBe("Agent accounts");
    expect(usage.label).toBe("Agent usage");
    expect(accounts.view).toBe("account.agent_accounts");
    expect(usage.view).toBe("account.agent_usage");
  });

  test("a coding-on adult sees both; a coding-off adult sees neither", () => {
    expect(pageIds(viewer("adult", "adult", ["coding.accounts"]))).toEqual(expect.arrayContaining(["agent-accounts", "agent-usage"]));
    expect(pageIds(viewer("adult", "adult"))).not.toContain("agent-accounts");
    expect(pageIds(viewer("adult", "adult"))).not.toContain("agent-usage");
  });

  test("a child or teen never sees either page, even with the capability", () => {
    for (const [role, band] of [["child", "child"], ["teen", "teen"]] as const) {
      const ids = pageIds(viewer(role, band, ["coding.accounts"]));
      expect(ids).toContain("profile");
      expect(ids).not.toContain("agent-accounts");
      expect(ids).not.toContain("agent-usage");
    }
  });
});

describe("Connect Claude Code (paste the code in Home)", () => {
  let signIn = "not_set_up";
  let sent: { key: string; body: unknown }[] = [];
  const attempt = (state: string, message: string | null = null) => ({ state, url: state === "waiting" ? "https://claude.example.com/authorize" : null, code: null, expires_at: null, message, command: null });
  const hub = (after: string) => {
    sent = []; signIn = "not_set_up";
    globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://hub.test"); const method = init?.method ?? "GET";
      sent.push({ key: `${method} ${url.pathname}`, body: init?.body ? JSON.parse(String(init.body)) : null });
      if (url.pathname === "/api/code/accounts") return Promise.resolve(Response.json({ allowed: true, agents: [{ id: "claude_code", kind: "login", state: signIn }] }));
      if (url.pathname.endsWith("/connect/code")) { if (after === "signed_in") signIn = "ready"; return Promise.resolve(Response.json(attempt(after, after === "failed" ? "The code was not accepted. Tap Connect to get a new link." : after === "waiting" ? "That is not the whole code." : null))); }
      if (method === "DELETE") signIn = "not_set_up";
      if (url.pathname.endsWith("/connect")) return Promise.resolve(Response.json(method === "POST" ? attempt("waiting") : attempt("idle")));
      return Promise.resolve(Response.json({}));
    }) as unknown as typeof fetch;
  };
  const row = (v: ReturnType<typeof open>) => within(v.container.querySelector<HTMLElement>('[data-agent="claude-code"]')!);
  const start = async (after: string) => {
    hub(after); const v = open(<AgentAccountsSettings person={sage} />);
    await waitFor(() => expect(row(v).getByRole("button", { name: "Connect" })).toBeTruthy());
    fireEvent.click(row(v).getByRole("button", { name: "Connect" }));
    await waitFor(() => expect(row(v).getByRole("link", { name: "Open sign-in page" })).toBeTruthy());
    return v;
  };

  test("Connect gives the link and a box for the code, and sends the pasted code once", async () => {
    const v = await start("signed_in");
    expect(row(v).getByRole("link", { name: "Open sign-in page" }).getAttribute("href")).toBe("https://claude.example.com/authorize");
    expect(row(v).getByRole("button", { name: "Cancel" })).toBeTruthy();
    const finish = row(v).getByRole("button", { name: "Finish sign-in" }) as HTMLButtonElement;
    expect(finish.disabled).toBe(true);
    const input = row(v).getByLabelText("3. Paste the long code") as HTMLInputElement;
    expect(input.getAttribute("autocomplete")).toBe("off");
    fireEvent.change(input, { target: { value: "  abc#def  " } });
    fireEvent.click(finish);
    await waitFor(() => expect(row(v).getByText("Connected")).toBeTruthy());
    expect(sent.filter((x) => x.key === "POST /api/code/accounts/claude_code/connect/code").map((x) => x.body)).toEqual([{ code: "abc#def" }]);
    expect(row(v).queryByRole("textbox")).toBeNull();
  });

  test("the emailed number is not a code: the box says where it goes and sends nothing", async () => {
    const v = await start("signed_in");
    fireEvent.change(row(v).getByLabelText("3. Paste the long code"), { target: { value: " 123456 " } });
    expect(row(v).getByText(/That number goes on Claude's own sign-in page/)).toBeTruthy();
    const finish = row(v).getByRole("button", { name: "Finish sign-in" }) as HTMLButtonElement;
    expect(finish.disabled).toBe(true);
    fireEvent.submit(finish.closest("form")!);
    expect(sent.some((x) => x.key.endsWith("/connect/code"))).toBe(false);
  });

  test("once connected it says so and can Disconnect, like Codex", async () => {
    const v = await start("signed_in");
    fireEvent.change(row(v).getByLabelText("3. Paste the long code"), { target: { value: "abc#def" } });
    fireEvent.click(row(v).getByRole("button", { name: "Finish sign-in" }));
    await waitFor(() => expect(row(v).getByText("Sign-in finished. Claude Code is connected.")).toBeTruthy());
    fireEvent.click(row(v).getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(row(v).getByRole("button", { name: "Connect" })).toBeTruthy());
    expect(sent.some((x) => x.key === "DELETE /api/code/accounts/claude_code/connect")).toBe(true);
  });

  test("a refused code says so and offers Connect again", async () => {
    const v = await start("failed");
    fireEvent.change(row(v).getByLabelText("3. Paste the long code"), { target: { value: "nope" } });
    fireEvent.click(row(v).getByRole("button", { name: "Finish sign-in" }));
    await waitFor(() => expect(row(v).getByText(/code was not accepted/)).toBeTruthy());
    expect(row(v).getByRole("button", { name: "Connect" })).toBeTruthy();
    expect(row(v).queryByRole("textbox")).toBeNull();
  });

  test("part of a code keeps the box open and says what was wrong", async () => {
    const v = await start("waiting");
    fireEvent.change(row(v).getByLabelText("3. Paste the long code"), { target: { value: "abc" } });
    fireEvent.click(row(v).getByRole("button", { name: "Finish sign-in" }));
    await waitFor(() => expect(row(v).getByText("That is not the whole code.")).toBeTruthy());
    expect(row(v).getByRole("textbox")).toBeTruthy();
  });
});
