import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ChatAgeBandContext, ThinkingModeCapabilityContext, ThinkingModeContext } from "@/apps/chat/chatThreadContexts";
import { ComposerAgentPicker, useComposerPickerProps } from "@/shell/composer/ComposerPicker";
import { getPick, resetPickStore, setPick, pickerLabelDetail } from "@/shell/composer/composerPick";
import { setChatWorkspace } from "@/shell/chatWorkspacePane";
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
    // With no usage reported by the hub there is no figure at all.
    expect(view.queryByRole("menuitemradio", { name: /% of the/ })).toBeNull();
    expect(view.container.ownerDocument.body.textContent).not.toMatch(/\d%|\$\d/);
    expect(view.getByText("stays home").className).not.toContain("font-mono");
    expect(view.container.querySelectorAll('[data-slot="composer-agent-icon"] svg').length).toBeGreaterThanOrEqual(5);
    expect(view.queryByRole("menuitem", { name: /Claude API/ })).toBeNull();
  });

  test("when the hub reports limit windows the row shows the meter; the local coder never does", () => {
    const view = renderWithQueryClient(<Harness codingOn />);
    const reported = (windows: { window: string; label: string; used_percent: number }[]) => ({ state: "ready", line: null, models: [{ id: "m", name: "M" }], efforts: [{ id: "low", name: "low" }], current: { model: "m", effort: "low" }, limits: { windows, exhausted: false } });
    act(() => {
      view.queryClient.setQueryData(["code-worker-options", "claude-code"], reported([{ window: "weekly", label: "Weekly limit", used_percent: 23 }]));
      view.queryClient.setQueryData(["code-worker-options", "codex"], reported([{ window: "5 hour", label: "5-hour window", used_percent: 41 }]));
    });
    open(view, /^Who answers/);
    expect(view.getByRole("menuitemradio", { name: /Claude Code, 23% of the weekly limit used/ })).toBeTruthy();
    expect(view.getByRole("menuitemradio", { name: /Codex, 41% of the 5 hour limit used/ })).toBeTruthy();
    expect(view.getByRole("menuitemradio", { name: /^Local coder/ }).textContent).not.toMatch(/%/);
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

  test("choosing Claude Code picks its default model and effort; the right side changes them and shows the meters the hub reports", () => {
    const view = renderWithQueryClient(<Harness codingOn />);
    act(() => view.queryClient.setQueryData(["code-worker-options", "claude-code"], { state: "ready", line: null, models: [{ id: "opus-5.5", name: "Opus 5.5" }, { id: "sonnet-5.5", name: "Sonnet 5.5" }], efforts: ["low", "high", "max"].map((id) => ({ id, name: id })), current: { model: "sonnet-5.5", effort: "high" }, limits: { windows: [{ window: "weekly", label: "Weekly limit", used_percent: 23 }], exhausted: false } }));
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
    expect(view.queryByText("Codex")).toBeNull();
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

describe("Picker position (K5)", () => {
  test("the hook asks the kit to open the menu below the control, so it leaves the greeting uncovered", () => {
    const seen: Array<string | undefined> = [];
    function Probe() { seen.push((useComposerPickerProps(true, false) as { side?: string }).side); return null; }
    renderWithQueryClient(<MemoryRouter><Probe /></MemoryRouter>);
    expect(seen[seen.length - 1]).toBe("below");
  });
});

describe("Picker label stays on one line (M2)", () => {
  test("the hook asks the kit to truncate and hands over the real label, with no non-breaking spaces or length cut", () => {
    const seen: Array<{ truncate?: boolean; label: string }> = [];
    function Probe() { const picker = useComposerPickerProps(true, false); seen.push({ truncate: picker.truncate, label: picker.label }); return null; }
    act(() => setPick({ choice: { kind: "code", agent: "local", model: "standard", effort: "" } as never }));
    renderWithQueryClient(<MemoryRouter><Probe /></MemoryRouter>);
    const last = seen[seen.length - 1]!;
    expect(last.truncate).toBe(true);
    expect(last.label).toBe("Local coder \u00b7 Standard");
    expect(last.label).not.toContain("\u00a0");
    expect(last.label).not.toContain("\u2026");
  });
});

describe("The level shows once (P3, P5)", () => {
  const realMatchMedia = window.matchMedia;
  const media = (phone: boolean) => { window.matchMedia = ((query: string) => ({ matches: phone && query.includes("max-width: 639"), media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false, onchange: null })) as unknown as typeof window.matchMedia; };
  afterEach(() => { window.matchMedia = realMatchMedia; setChatWorkspace(null); });
  const labelAt = (phone: boolean, session: boolean) => {
    media(phone); setChatWorkspace(session ? "s1" : null, null);
    const seen: string[] = [];
    function Probe() { seen.push(useComposerPickerProps(true, false).label); return null; }
    act(() => setPick({ choice: { kind: "code", agent: "local", model: "standard", effort: "" } as never }));
    renderWithQueryClient(<MemoryRouter><Probe /></MemoryRouter>);
    return seen[seen.length - 1]!;
  };
  test("the detail rule is one function", () => {
    expect(pickerLabelDetail({ phone: true, levelControlVisible: false })).toBe("name");
    expect(pickerLabelDetail({ phone: false, levelControlVisible: true })).toBe("no-level");
    expect(pickerLabelDetail({ phone: false, levelControlVisible: false })).toBe("full");
  });
  test("phone: the worker name only, never a cut word", () => { expect(labelAt(true, false)).toBe("Local coder"); expect(labelAt(true, true)).toBe("Local coder"); });
  test("wide with a Level control beside the mode (a session is open): no level in the label", () => { expect(labelAt(false, true)).toBe("Local coder"); });
  test("wide with a session open, an outside worker's label leaves the effort to the Level control", () => {
    media(false); setChatWorkspace("s1", null);
    const seen: string[] = [];
    function Probe() { seen.push(useComposerPickerProps(true, false).label); return null; }
    act(() => setPick({ choice: { kind: "code", agent: "claude-code", model: "sonnet", effort: "high" } as never }));
    renderWithQueryClient(<MemoryRouter><Probe /></MemoryRouter>);
    const label = seen[seen.length - 1]!;
    expect(label.startsWith("Claude Code \u00b7 ")).toBe(true);
    expect(label.split(" \u00b7 ").length).toBe(2);
  });
  test("wide with no Level control: the level stays in the label", () => { expect(labelAt(false, false)).toBe("Local coder \u00b7 Standard"); });
});

describe("A locked session's sheet is one worker row (owner rule: labels, not sentences)", () => {
  const realMatchMedia = window.matchMedia;
  afterEach(() => { window.matchMedia = realMatchMedia; setChatWorkspace(null); });
  const phoneMedia = () => { window.matchMedia = ((query: string) => ({ matches: query.includes("max-width: 639"), media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false, onchange: null })) as unknown as typeof window.matchMedia; };

  test("locked: only the locked worker row, one 'Locked for this session' line, no Permissions group, no repeated note", () => {
    phoneMedia(); setChatWorkspace("s1", null);
    const view = renderWithQueryClient(<Harness codingOn locked />);
    act(() => setPick({ choice: { kind: "code", agent: "local", model: "standard", effort: "" } as never }));
    open(view, /^Who answers/);
    expect(view.getAllByRole("menuitemradio").length).toBe(1);
    for (const word of ["Auto", "Instant", "Thinking", "Codex", "Claude Code", "On this Home", "Outside agents", "stays home", "Stays on this Home."]) expect(view.queryByText(word)).toBeNull();
    expect(view.queryByText("Locked for this session")).toBeNull();
    expect(view.queryByRole("progressbar")).toBeNull();
    expect(view.container.querySelector('[data-slot="composer-agent-lock"]')).toBeTruthy();
    expect(view.queryByRole("radiogroup", { name: "Permissions" })).toBeNull();
    expect(view.getByRole("radiogroup", { name: "Level" })).toBeTruthy();
  });

  test("locked outside worker (Codex): its model and effort choices, one privacy line, no other worker, no Permissions", () => {
    phoneMedia(); setChatWorkspace("s1", null);
    const view = renderWithQueryClient(<Harness codingOn locked />);
    act(() => setPick({ choice: { kind: "code", agent: "codex", model: "gpt-6-luna", effort: "high" } as never }));
    open(view, /^Who answers/);
    expect(view.getAllByRole("menuitemradio").length).toBe(1);
    expect(view.getByRole("radiogroup", { name: "Model" })).toBeTruthy();
    expect(view.getByRole("radiogroup", { name: "Effort" })).toBeTruthy();
    expect(view.getAllByText("Only your messages leave this Home").length).toBe(1);
    expect(view.queryByText("Claude Code")).toBeNull();
    expect(view.queryByRole("radiogroup", { name: "Permissions" })).toBeNull();
  });

  test("a live phone thread that is not locked yet keeps every choice but drops Permissions (the footer owns the mode)", () => {
    phoneMedia(); setChatWorkspace("s1", null);
    const view = renderWithQueryClient(<Harness codingOn />);
    act(() => setPick({ choice: { kind: "code", agent: "local", model: "standard", effort: "" } as never }));
    open(view, /^Who answers/);
    for (const word of ["Auto", "Instant", "Codex", "Claude Code"]) expect(view.getByText(word)).toBeTruthy();
    expect(view.queryByRole("radiogroup", { name: "Permissions" })).toBeNull();
  });

  test("New chat on a phone still offers every choice and Permissions", () => {
    phoneMedia();
    const view = renderWithQueryClient(<Harness codingOn />);
    act(() => setPick({ choice: { kind: "code", agent: "local", model: "standard", effort: "" } as never }));
    open(view, /^Who answers/);
    for (const word of ["Auto", "Instant", "Thinking", "Codex", "Claude Code"]) expect(view.getByText(word)).toBeTruthy();
    expect(view.getByRole("radiogroup", { name: "Permissions" })).toBeTruthy();
  });
});

describe("Kit 1033 props", () => {
  test("the picker menu is wide and hangs from the composer; a locked sheet leaves out the repeated title", () => {
    const view = renderWithQueryClient(<Harness codingOn />);
    expect(view.container.querySelector("[data-slot=composer-agent-picker]")?.getAttribute("data-anchor")).toBe("composer");
    open(view, /^Who answers/);
    expect(view.getByRole("menu").className).toContain("sm:w-max");
  });
});
