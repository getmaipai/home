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
const ready = (models: string[], efforts = ["low", "medium"]) => ({ state: "ready", line: null, models: models.map((name) => ({ id: name.toLowerCase().replace(" ", "-"), name })), efforts: efforts.map((id) => ({ id, name: id })), current: { model: models[0]!.toLowerCase().replace(" ", "-"), effort: "medium" } });
const signIn = (view: View) => act(() => {
  view.queryClient.setQueryData(["code-worker-options", "claude-code"], ready(["Sonnet 5.6"]));
  view.queryClient.setQueryData(["code-worker-options", "codex"], ready(["GPT-6 Luna"], ["low", "high"]));
});
const open = (view: View, name: RegExp) => fireEvent.click(view.getByRole("button", { name }));

beforeEach(() => { resetPickStore(); modes = []; });
afterEach(cleanup);

const item = (view: View, name: RegExp) => view.getByRole("menuitem", { name });
const leaf = (view: View, name: RegExp) => view.getByRole("menuitemradio", { name });

describe("Provider-first menu (PREP-42)", () => {
  test("no provider set up: no heading, no Set up row, and the menu opens straight to Local's choices", () => {
    const view = renderWithQueryClient(<Harness codingOn />);
    // Not set up: the hub refuses the options route, so there is nothing for that provider (a set-up one always answers with a state).
    open(view, /^Who answers/);
    for (const word of ["Leaves your home", "Codex", "Claude", "Claude API", "Set up"]) expect(view.queryByText(word)).toBeNull();
    expect(leaf(view, /^Standard/).getAttribute("aria-checked")).toBe("true");
    // PREP-50: with no level named by the hub, Boost and Max are not offered.
    for (const name of [/^Boost/, /^Max/]) expect(view.queryByRole("menuitemradio", { name })).toBeNull();
    fireEvent.click(item(view, /^Thinking/));
    fireEvent.click(leaf(view, /^On/));
    expect(modes).toEqual(["thinking"]);
  });

  test("Local first, then what leaves the home: only the providers that are set up; no Auto, Instant or Thinking top rows and no right-hand pane", () => {
    const view = renderWithQueryClient(<Harness codingOn />);
    expect(view.getByRole("button", { name: "Who answers: Local Standard" })).toBeTruthy();
    signIn(view);
    open(view, /^Who answers/);
    expect(view.getByText("Leaves your home")).toBeTruthy();
    const names = view.getAllByRole("menuitem").map((row) => row.querySelector('[data-slot="composer-agent-name"]')?.textContent);
    expect(names).toEqual(["Local", "Claude", "Codex"]);
    for (const word of ["Auto", "Instant", "Local coder", "On this Home", "Outside agents"]) expect(view.queryByText(word)).toBeNull();
    expect(view.queryByRole("radiogroup")).toBeNull();
    expect(view.container.ownerDocument.body.textContent).not.toMatch(/\d%|\$\d/);
  });

  test("Local's side menu: Standard, Boost, Max, then Thinking; a level and Thinking are picked there", () => {
    const view = renderWithQueryClient(<Harness codingOn />);
    signIn(view);
    act(() => { view.queryClient.setQueryData(["chat-levels"], { levels: ["standard", "boost", "max"] }); });
    open(view, /^Who answers/);
    fireEvent.click(item(view, /^Local/));
    expect(leaf(view, /^Standard/).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(item(view, /^Thinking.*Off/));
    fireEvent.click(leaf(view, /^On/));
    expect(modes).toEqual(["thinking"]);
    open(view, /^Who answers/);
    fireEvent.click(item(view, /^Local/));
    fireEvent.click(leaf(view, /^Max/));
    expect(getPick().choice).toMatchObject({ kind: "code", agent: "local", model: "max" });
    // PREP-52: Max is a thinking level, so Thinking is On with nothing to switch.
    open(view, /^Who answers/);
    fireEvent.click(item(view, /^Local/));
    expect(view.queryByRole("menuitem", { name: /^Thinking/ })).toBeNull();
    expect(leaf(view, /^Thinking.*On/).getAttribute("aria-checked")).toBe("true");
  });

  test("a provider's side menu holds its models and Effort; the closed control says provider, model and effort", () => {
    const view = renderWithQueryClient(<Harness codingOn />);
    act(() => view.queryClient.setQueryData(["code-worker-options", "claude-code"], { state: "ready", line: null, models: ["Opus 5.5", "Sonnet 5.6", "Haiku 5.5", "Fable 5.2", "Opus 5"].map((name) => ({ id: name.toLowerCase().replace(" ", "-"), name })), efforts: ["low", "medium"].map((id) => ({ id, name: id })), current: { model: "sonnet-5.6", effort: "medium" } }));
    open(view, /^Who answers/);
    fireEvent.click(item(view, /^Claude(?! API)/));
    expect(view.queryByRole("menuitemradio", { name: /^Opus 5$/ })).toBeNull();
    fireEvent.click(item(view, /^More models/));
    expect(leaf(view, /^Opus 5$/)).toBeTruthy();
    fireEvent.click(leaf(view, /^Sonnet 5.6/));
    expect(view.getByRole("button", { name: "Who answers: Claude Sonnet 5.6 \u00b7 Medium" })).toBeTruthy();
    open(view, /^Who answers/);
    fireEvent.click(item(view, /^Claude(?! API)/));
    fireEvent.click(item(view, /^Effort.*Medium/));
    fireEvent.click(leaf(view, /^Low/));
    expect(getPick().choice).toEqual({ kind: "code", agent: "claude-code", model: "sonnet-5.6", effort: "low" });
  });

  test("a started session shows its own provider alone, locked, and its choices still change", () => {
    const view = renderWithQueryClient(<Harness codingOn locked />);
    act(() => setPick({ choice: { kind: "code", agent: "codex", model: "gpt-6-luna", effort: "high" } }));
    open(view, /^Who answers/);
    expect(view.getByLabelText("This session stays with Codex")).toBeTruthy();
    expect(view.getAllByRole("menuitem").length).toBe(1);
    fireEvent.click(item(view, /^Codex/));
    fireEvent.click(item(view, /^Effort/));
    fireEvent.click(leaf(view, /^Low/));
    expect(getPick().choice).toMatchObject({ agent: "codex", effort: "low" });
  });

  test("a coding-off person sees only Auto and the chat choices: no provider, no Set up", () => {
    const view = renderWithQueryClient(<Harness codingOn={false} />);
    open(view, /^Who answers/);
    expect(view.getByText("Instant")).toBeTruthy();
    for (const word of ["Leaves your home", "Local", "Claude", "Codex", "Set up"]) expect(view.queryByText(word)).toBeNull();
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
    expect(last.label).toBe("Local Standard");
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
  test("phone: the worker name only, never a cut word", () => { expect(labelAt(true, false)).toBe("Local"); expect(labelAt(true, true)).toBe("Local"); });
  test("wide with a Level control beside the mode (a session is open): no level in the label", () => { expect(labelAt(false, true)).toBe("Local"); });
  test("wide with a session open, an outside worker's label leaves the effort to the Level control", () => {
    media(false); setChatWorkspace("s1", null);
    const seen: string[] = [];
    function Probe() { seen.push(useComposerPickerProps(true, false).label); return null; }
    act(() => setPick({ choice: { kind: "code", agent: "claude-code", model: "sonnet", effort: "high" } as never }));
    renderWithQueryClient(<MemoryRouter><Probe /></MemoryRouter>);
    const label = seen[seen.length - 1]!;
    expect(label.startsWith("Claude ")).toBe(true);
    expect(label).not.toContain("\u00b7");
  });
  test("wide with no Level control: the level stays in the label", () => { expect(labelAt(false, false)).toBe("Local Standard"); });
});

describe("Kit 1033 props", () => {
  test("the picker menu is wide and hangs from the composer; a locked sheet leaves out the repeated title", () => {
    const view = renderWithQueryClient(<Harness codingOn />);
    expect(view.container.querySelector("[data-slot=composer-agent-picker]")?.getAttribute("data-anchor")).toBe("composer");
    open(view, /^Who answers/);
    expect(view.getByRole("menu", { name: "Who answers" }).className).toContain("w-max");
  });
});

describe("a provider that is out of usage (PREP-49)", () => {
  const signOut = (view: View) => act(() => {
    view.queryClient.setQueryData(["code-worker-options", "codex"], { ...ready(["GPT-6 Luna"], ["low", "high"]), limits: { windows: [{ window: "five_hour", label: "5h", used_percent: 100, resets_at: new Date(Date.now() + 3_600_000).toISOString() }], exhausted: true } });
  });

  test("its row says when it comes back, its models and effort cannot be picked, and the menu lists every window", () => {
    const view = renderWithQueryClient(<Harness codingOn />);
    signOut(view);
    open(view, /^Who answers/);
    const codex = item(view, /^Codex/);
    expect(codex.textContent).toContain("Out until ");
    fireEvent.click(codex);
    expect((leaf(view, /^GPT-6 Luna/) as HTMLButtonElement).disabled).toBe(true);
    expect((item(view, /^Effort/) as HTMLButtonElement).disabled).toBe(true);
    const notes = view.container.querySelector('[data-slot="composer-agent-notes"]')!.textContent!;
    expect(notes).toMatch(/5 hour limit100% used\. Resets .+Weekly limitNot reported/);
    fireEvent.click(leaf(view, /^GPT-6 Luna/));
    expect(getPick().choice.kind).toBe("auto");
  });

  test("Local is still there to pick", () => {
    const view = renderWithQueryClient(<Harness codingOn />);
    signOut(view);
    // PREP-52: Max is offered only when the hub lists it.
    act(() => { view.queryClient.setQueryData(["chat-levels"], { levels: ["standard", "boost", "max"] }); });
    open(view, /^Who answers/);
    fireEvent.click(item(view, /^Local/));
    fireEvent.click(leaf(view, /^Max/));
    expect(getPick().choice).toMatchObject({ agent: "local", model: "max" });
  });
});
