import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ChatAgeBandContext, ThinkingModeCapabilityContext, ThinkingModeContext } from "@/apps/chat/chatThreadContexts";
import { ComposerAgentPicker, fitPickerLabel, useComposerPickerProps } from "@/shell/composer/ComposerPicker";
import { getPick, resetPickStore, setPick } from "@/shell/composer/composerPick";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

let modes: string[] = [];
function Both({ codingOn, locked }: { codingOn: boolean; locked: boolean }) {
  const picker = useComposerPickerProps(codingOn, locked);
  return <ComposerAgentPicker {...picker} />;
}
function Harness({ codingOn, locked = false }: { codingOn: boolean; locked?: boolean }) {
  return (
    <MemoryRouter>
      <ChatAgeBandContext.Provider value="adult">
        <ThinkingModeContext.Provider value={{ mode: "instant", setMode: (m: "instant" | "thinking") => void modes.push(m) }}>
          <ThinkingModeCapabilityContext.Provider value="switchable"><Both codingOn={codingOn} locked={locked} /></ThinkingModeCapabilityContext.Provider>
        </ThinkingModeContext.Provider>
      </ChatAgeBandContext.Provider>
    </MemoryRouter>
  );
}
type View = ReturnType<typeof renderWithQueryClient>;
const open = (view: View, name: RegExp) => fireEvent.click(view.getByRole("button", { name }));

beforeEach(() => { resetPickStore(); modes = []; });
afterEach(cleanup);

describe("Auto picker", () => {
  test("closed it says Auto; open it lists On this Home and Outside agents with usage (Claude API is hidden: not available on this home)", () => {
    const view = renderWithQueryClient(<Harness codingOn />);
    expect(view.getByRole("button", { name: "Who answers: Auto" }).textContent).toContain("Auto");
    open(view, /^Who answers/);
    for (const word of ["On this Home", "Outside agents", "Instant", "Thinking", "Local coder", "Claude Code", "Codex"]) expect(view.getByText(word)).toBeTruthy();
    // K3: a usage figure says what it measures; K1: descriptions are plain words, never monospace.
    expect(view.getByRole("menuitemradio", { name: /Claude Code, 23% of the weekly limit used/ })).toBeTruthy();
    expect(view.getByRole("menuitemradio", { name: /Codex, 41% of the 5 hour limit used/ })).toBeTruthy();
    expect(view.getByText("stays home").className).not.toContain("font-mono");
    expect(view.container.querySelectorAll('[data-slot="composer-agent-icon"] svg').length).toBeGreaterThanOrEqual(5);
    expect(view.queryByRole("menuitem", { name: /Claude API/ })).toBeNull();
  });

  test("a coding-off person sees only Auto and the chat choices: no outside agent, no local coder, no Set up, no permissions", () => {
    const view = renderWithQueryClient(<Harness codingOn={false} />);
    open(view, /^Who answers/);
    expect(view.getByText("Instant")).toBeTruthy();
    for (const word of ["Outside agents", "Local coder", "Claude Code", "Codex", "Set up"]) expect(view.queryByText(word)).toBeNull();
    expect(view.queryByRole("button", { name: /^Permissions/ })).toBeNull();
  });

  test("choosing Thinking sets the answer style and the last choice", () => {
    const view = renderWithQueryClient(<Harness codingOn />);
    open(view, /^Who answers/);
    fireEvent.click(view.getByText("Thinking"));
    expect(modes).toEqual(["thinking"]);
    expect(getPick().choice).toEqual({ kind: "chat", id: "thinking" });
  });

  test("choosing Claude Code picks its default model and effort; the right side changes them and shows the meters", () => {
    const view = renderWithQueryClient(<Harness codingOn />);
    open(view, /^Who answers/);
    fireEvent.click(view.getByText("Claude Code"));
    expect(getPick().choice).toEqual({ kind: "code", agent: "claude-code", model: "sonnet-5.5", effort: "high" });
    expect(view.getByRole("button", { name: /Claude Code \u00b7 Sonnet 5.5 \u00b7 high/ })).toBeTruthy();
    fireEvent.click(view.getByRole("radio", { name: /Opus 5.5/ }));
    fireEvent.click(view.getByRole("radio", { name: "max" }));
    expect(getPick().choice).toEqual({ kind: "code", agent: "claude-code", model: "opus-5.5", effort: "max" });
    expect(view.getByRole("progressbar", { name: "Weekly limit" }).getAttribute("aria-valuenow")).toBe("23");
  });

  test("a started outside-agent session shows the worker locked; model and effort still change", () => {
    const view = renderWithQueryClient(<Harness codingOn locked />);
    act(() => setPick({ choice: { kind: "code", agent: "claude-code", model: "sonnet-5.5", effort: "high" } }));
    open(view, /^Who answers/);
    expect(view.getByLabelText("This session stays with Claude Code")).toBeTruthy();
    fireEvent.click(view.getByText("Codex"));
    expect(getPick().choice).toMatchObject({ agent: "claude-code" });
    fireEvent.click(view.getByRole("radio", { name: "low" }));
    expect(getPick().choice).toMatchObject({ agent: "claude-code", effort: "low" });
  });

  test("permissions live inside the picker panel with the worker, not as a second control", () => {
    const view = renderWithQueryClient(<Harness codingOn />);
    expect(view.queryByRole("button", { name: /^Permissions/ })).toBeNull();
    open(view, /^Who answers/);
    fireEvent.click(view.getByText("Claude Code"));
    expect(view.getByRole("radiogroup", { name: "Permissions" })).toBeTruthy();
    fireEvent.click(view.getByRole("radio", { name: "Plan" }));
    expect(getPick().permission).toBe("plan");
  });
});

describe("Picker label stays on one line (M2)", () => {
  test("the closed label cannot wrap: its spaces are non-breaking", () => {
    expect(fitPickerLabel("Local coder \u00b7 Standard", 40)).toBe("Local\u00a0coder\u00a0\u00b7\u00a0Standard");
  });
  test("when too long, the level and model part is cut first and the worker name stays whole", () => {
    const out = fitPickerLabel("Claude Code \u00b7 Sonnet 5.5 \u00b7 high", 20);
    expect(out.startsWith("Claude\u00a0Code")).toBe(true);
    expect(out.endsWith("\u2026")).toBe(true);
    expect(out.length).toBeLessThanOrEqual(20);
  });
  test("a label with no level part is left whole", () => {
    expect(fitPickerLabel("Auto", 3)).toBe("Auto");
  });
});
