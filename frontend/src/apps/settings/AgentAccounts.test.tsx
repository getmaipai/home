import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { AgentAccountsSettings } from "@/apps/settings/AgentAccounts";
import { AgentUsageSettings } from "@/apps/settings/AgentUsage";
import { AGENT_ACCOUNTS, AGENT_USAGE } from "@/apps/settings/agentAccountsFixture";
import { settingsArea } from "@/shell/pages/settings/settingsAreas";
import { visibleGroups, visiblePages, type SettingsViewer } from "@maipai/ui/src/settings/settingsAudience";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

afterEach(cleanup);

const sage = { id: "p-sage", display_name: "Sage", role: "adult" } as never;
const open = (node: React.ReactNode) => renderWithQueryClient(<MemoryRouter>{node}</MemoryRouter>);

describe("Accounts page (fixture data, no credentials)", () => {
  test("lists the four agents with status and where each one runs", () => {
    const view = open(<AgentAccountsSettings person={sage} />);
    const rows = [...view.container.querySelectorAll<HTMLElement>("[data-agent]")];
    expect(rows.map((row) => row.querySelector("[data-slot=item-title]")?.textContent)).toEqual(["Local coder", "Claude Code", "Codex", "Claude API"]);
    expect(within(rows[1]!).getByText("Runs on Anthropic")).toBeTruthy();
    expect(view.getByText("Runs on OpenAI")).toBeTruthy();
    expect(view.getByText("Runs in your home")).toBeTruthy();
    expect(view.getAllByText("Connected").length).toBe(2);
    expect(view.getAllByText("Set up").length).toBeGreaterThan(0);
  });

  test("Claude Code and Codex use the sign-in on that computer; Home never holds the token", () => {
    const view = open(<AgentAccountsSettings person={sage} />);
    expect(view.getByText(/uses the sign-in on that computer/i)).toBeTruthy();
    expect(view.getByText(/ChatGPT sign-in on that computer/i)).toBeTruthy();
    expect(view.getAllByText(/Home never holds the token/i).length).toBe(2);
  });

  test("Claude API shows a disabled Add key stub and no key field", () => {
    const view = open(<AgentAccountsSettings person={sage} />);
    const add = view.getByRole("button", { name: "Add key" }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    expect(view.container.querySelector("input, textarea")).toBeNull();
    expect(view.getByText(/not available yet/i)).toBeTruthy();
  });

  test("no brand marks: only generic glyphs and written names", () => {
    const view = open(<AgentAccountsSettings person={sage} />);
    expect(view.container.querySelector("img")).toBeNull();
    for (const account of AGENT_ACCOUNTS) expect(account.glyph).toMatch(/^[a-z-]+$/);
  });
});

describe("Usage page (fixture data)", () => {
  test("shows tokens per agent for the week and a meter only where the agent reports a limit", () => {
    const view = open(<AgentUsageSettings person={sage} />);
    expect(view.getAllByRole("region").length).toBe(AGENT_USAGE.length);
    const meters = (name: string) => within(view.getByRole("region", { name })).queryAllByRole("progressbar");
    expect(meters("Claude Code").length).toBe(1);
    expect(meters("Codex").length).toBe(2);
    expect(meters("Local coder").length).toBe(0);
    expect(meters("Claude API").length).toBe(0);
  });

  test("each agent card is one padded block: chart, cost and meters sit in the card's content, the intro stays above the cards", () => {
    const view = open(<AgentUsageSettings person={sage} />);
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

  test("cost shows only where an agent reports it, and a missing agent says it is not set up", () => {
    const view = open(<AgentUsageSettings person={sage} />);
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
    expect(pageIds(viewer("adult", "adult", ["coding.allowed_for_me"]))).toEqual(expect.arrayContaining(["agent-accounts", "agent-usage"]));
    expect(pageIds(viewer("adult", "adult"))).not.toContain("agent-accounts");
    expect(pageIds(viewer("adult", "adult"))).not.toContain("agent-usage");
  });

  test("a child or teen never sees either page, even with the capability", () => {
    for (const [role, band] of [["child", "child"], ["teen", "teen"]] as const) {
      const ids = pageIds(viewer(role, band, ["coding.allowed_for_me"]));
      expect(ids).toContain("profile");
      expect(ids).not.toContain("agent-accounts");
      expect(ids).not.toContain("agent-usage");
    }
  });
});
