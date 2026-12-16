// CODE-UI-04: the small New session card over a session (Command N): what it shows and where Start goes.
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { Dialog, DialogContent } from "@maipai/ui/src/ui/dialog";
import { NewSessionChoices, newSessionChoicesHref } from "./NewSessionChoices";
import type { CodeSession } from "./codeApi";

afterEach(cleanup);

const session: CodeSession = {
  id: "csess-abc123", title: "Check every backup", mode: "ask", state: "idle", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-15T10:00:00Z",
  repo: { kind: "none", base_branch: "main", work_branch: "code/x" },
};

function Where() { const l = useLocation(); return <p data-testid="where">{l.pathname + l.search}</p>; }

describe("the New session card", () => {
  test("names the computer, the folder and what the agent may do, and Not now closes it", () => {
    let closed = 0;
    render(<MemoryRouter><Dialog open><DialogContent><NewSessionChoices session={session} computer="studio" speaker="Tessa" onClose={() => { closed += 1; }} /></DialogContent></Dialog></MemoryRouter>);
    expect(within(document.body).getByText("Starts fresh. This chat stays as it is.")).toBeTruthy();
    expect(document.querySelector('[data-slot="code-new-computer"]')?.textContent).toContain("studio");
    expect(within(document.body).getByText("Tessa may")).toBeTruthy();
    expect(within(document.body).getByText("Asks first")).toBeTruthy();
    fireEvent.click(within(document.body).getByRole("button", { name: "Not now" }));
    expect(closed).toBe(1);
  });

  test("Start opens the new-session page with this session's choices", () => {
    render(<MemoryRouter initialEntries={["/apps/code/csess-abc123"]}><Routes><Route path="*" element={<><Dialog open><DialogContent><NewSessionChoices session={session} onClose={() => {}} /></DialogContent></Dialog><Where /></>} /></Routes></MemoryRouter>);
    fireEvent.click(within(document.body).getByRole("button", { name: "Start" }));
    expect(within(document.body).getByTestId("where").textContent).toBe("/apps/code?like=csess-abc123&mode=ask");
    expect(newSessionChoicesHref("csess-abc123", "plan", "garden")).toBe("/apps/code?like=csess-abc123&mode=plan&folder=garden");
  });
});
