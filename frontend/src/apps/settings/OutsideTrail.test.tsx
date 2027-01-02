// The record of what left this home for an outside agent: a person's own sends, and admin counts that name nobody.
import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { OutsideCounts, OutsideSends } from "@/apps/settings/OutsideTrail";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

const original = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = original; });
const reply = (body: unknown) => { globalThis.fetch = mock(() => Promise.resolve(Response.json(body))) as unknown as typeof fetch; };
const draw = (node: React.ReactNode) => renderWithQueryClient(<MemoryRouter>{node}</MemoryRouter>);

describe("what was sent to outside agents", () => {
  test("my sends name the agent and the size, never the words", async () => {
    reply({ sends: [{ id: "s1", person_id: "p-sage", session_id: "cs-1", worker: "codex", provider: "openai", bytes: 2048, attachments: 1, at: "2027-01-02T10:00:00.000Z" }] });
    const view = draw(<OutsideSends />);
    expect(await view.findByText(/Codex/)).toBeTruthy();
    expect(view.container.textContent).toContain("2.0 KB, 1 attached file");
  });
  test("with nothing sent it says so", async () => {
    reply({ sends: [] });
    expect(await draw(<OutsideSends />).findByText("Nothing has been sent to an outside agent.")).toBeTruthy();
  });
  test("admin counts are per day and company, with no person", async () => {
    reply({ totals: { sends: 3, bytes: 3000, attachments: 0 }, days: [{ day: "2027-01-02", provider: "anthropic", sends: 3, bytes: 3000, attachments: 0 }] });
    const view = draw(<OutsideCounts />);
    expect(await view.findByText(/Anthropic/)).toBeTruthy();
    expect(view.container.textContent).toContain("3 messages");
  });
});
