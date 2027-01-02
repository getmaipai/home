// Track F (decision 22): one thread, coding parts drawn by kit Elements, companion turns and agent turns marked by who made them,
// a companion picture with "Add to project" and "Send to agent", and the privacy line.
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { codeComposerModes, codeFieldCandidates, noticeLine, phoneComposerModes, threadComponents, toThreadMessages } from "./CodeThread";
import { pickFittingPlaceholder } from "@/lib/fittingPlaceholder";
import { stateWord } from "./codeTranscript";
import { AuthorMark, CompanionPicture, PrivacyLine, authorOf, diffOf, subSessionCard, toolBurstNode } from "./codeThreadParts";
import type { CodeMessage } from "./codeApi";

afterEach(cleanup);
const at = "2026-12-25T10:00:00.000Z";
const companion = { kind: "companion" as const, id: "clover" };

describe("turns are split by who made them", () => {
  const messages = [{ id: "m1", seq: 1, role: "agent", created_at: at, parts: [
    { type: "text", text: "Fixing the sort." },
    { type: "text", text: "Side note from me.", author: companion },
    { type: "image", src: "/chat-art/music.webp", alt: "A sketch", author: companion, action: "add_to_project" },
    { type: "text", text: "Back to the agent." },
  ] }] as unknown as CodeMessage[];
  test("a companion run of parts becomes its own assistant message with its author; agent parts stay agent", () => {
    const out = toThreadMessages(messages, false);
    expect(out.map((m) => authorOf(m))).toEqual(["agent", "companion:clover", "agent"]);
    expect(out[1]!.content).toHaveLength(2);
  });
  test("a part with no author is the agent's", () => {
    expect(authorOf({ role: "assistant", content: [] })).toBe("agent");
  });
});

describe("the tool burst", () => {
  test("a run of tool use is one collapsed line", () => {
    const { container } = render(<>{toolBurstNode([{ name: "read", summary: "a.ts" }, { name: "read", summary: "b.ts" }, { name: "command", summary: "bun test", failed: true }])}</>);
    expect(container.querySelector("[data-slot=tool-group-burst]")?.textContent).toContain("Read 2 files, ran 1 command");
  });
});

describe("diff of a file change", () => {
  test("the agent's patch text is handed to the kit diff", () => {
    expect(diffOf("@@ -1 +1 @@\n-a\n+b")).toContain("+b");
    expect(diffOf("just words")).toBeUndefined();
  });
});

describe("who spoke", () => {
  test("a companion turn names the companion, an agent turn names the agent", () => {
    expect(render(<AuthorMark author="companion:clover" companionName="Clover" agentName="Local coder" />).container.textContent).toContain("Clover");
    cleanup();
    expect(render(<AuthorMark author="agent" companionName="Clover" agentName="Local coder" />).container.textContent).toContain("Local coder");
  });
});

describe("the companion's picture", () => {
  test("Add to project and Send to agent are separate; nothing is added or sent until pressed; the privacy line is there", () => {
    const calls: string[] = [];
    const { getByText, container } = render(<CompanionPicture src="/x.webp" alt="A sketch" onAdd={() => calls.push("add")} onSend={() => calls.push("send")} />);
    expect(calls).toEqual([]);
    expect(container.textContent).toContain("stays on this hub");
    fireEvent.click(getByText("Add to project"));
    expect(calls).toEqual(["add"]);
    fireEvent.click(getByText("Send to agent"));
    expect(calls).toEqual(["add", "send"]);
  });
  test("the privacy line says only a sent answer reaches an outside agent", () => {
    expect(render(<PrivacyLine />).container.textContent).toContain("Only what you send to the agent");
  });
});

import { HelpersList, ProjectAttached, workerWords } from "./codeThreadParts";
describe("helpers and the attached line", () => {
  test("a helper card shows worker, branch, state and Open; its request sits on the card", () => {
    let opened = 0;
    const { container, getByText } = render(<HelpersList cards={[{ helper: { id: "h", title: "Redraw the cover grid", state: "needs_you", worker: workerWords("claude_code"), branch: "code/grid" }, onOpen: () => { opened += 1; }, request: <p>Install a package?</p> }]} />);
    const text = container.textContent!;
    for (const part of ["Redraw the cover grid", "Claude Code", "code/grid", "needs you", "Install a package?"]) expect(text).toContain(part);
    fireEvent.click(getByText("Open"));
    expect(opened).toBe(1);
  });
  test("N9: a helper card takes the full thread column, not the kit's narrow default", () => {
    const { container } = render(<HelpersList cards={[{ helper: { id: "h", title: "Redraw the cover grid", state: "working" }, onOpen: () => {} }]} />);
    const card = container.querySelector('[data-slot="task-card"]') as HTMLElement;
    expect(card.className).not.toContain("max-w-sm");
    expect(card.className).toContain("w-full");
  });
  test("the attached line names the project and where it runs", () => {
    // R4: one small muted line, folder, a dot, computer; no heading and no monospace name.
    const view = render(<ProjectAttached project="clover-site" where="Studio, fix/footer" />);
    expect(view.container.textContent).toBe("Project attached \u00b7 clover-site \u00b7 Studio \u00b7 fix/footer");
    expect(view.container.querySelector("b, .font-mono")).toBeNull();
    // The folder and the computer each carry an icon; the line stays one row of muted text.
    expect(view.container.querySelectorAll("p svg").length).toBe(2);
  });
});

describe("one place for status in the coding chat", () => {
  test("PREP-21: a wide screen draws the row under the box in both places; an embedded phone leaves it to its meta row", () => {
    for (const components of [threadComponents(true), threadComponents(false)]) {
      expect(components.composerUnderRow).toBe(true);
      expect(typeof components.ComposerFooterLead).toBe("function");
      expect("ComposerFooterEnd" in components).toBe(false);
    }
    const phone = threadComponents(true, true);
    expect("composerUnderRow" in phone).toBe(false);
    expect("ComposerFooterLead" in phone).toBe(false);
    expect("ComposerFooterEnd" in phone).toBe(false);
  });
});

describe("a helper card", () => {
  test("shows the worker, model, effort and branch in full on their own line, with only the state in the small corner", () => {
    const view = render(<>{subSessionCard({ id: "h1", title: "Dark theme", state: "working", worker: "Claude Code helper", model: "sonnet", effort: "high", branch: "code/dark" }, () => undefined)}</>);
    const facts = view.container.querySelector('[data-slot="helper-facts"]')!;
    expect(facts.textContent).toBe("Claude Code helper \u00b7 sonnet \u00b7 high \u00b7 code/dark");
    expect(view.container.textContent).toContain("working");
  });
});

describe("the agent's turns never show a running bullet of their own", () => {
  test("the last message of a running turn is complete; the running line below it carries the state", () => {
    const [last] = toThreadMessages([{ id: "m1", seq: 1, role: "agent", created_at: at, parts: [{ type: "text", text: "On it." }] }], true).slice(-1);
    expect(last!.status).toEqual({ type: "complete", reason: "stop" });
  });
});

describe("the helpers row", () => {
  test("R6: no helpers message is added unless the session started helpers, so no blank row sits above the composer", () => {
    const m = [{ id: "m1", seq: 1, role: "agent", created_at: at, parts: [{ type: "text", text: "On it." }] }] as CodeMessage[];
    expect(toThreadMessages(m, false, false, undefined).some((x) => x.id?.startsWith("helpers-"))).toBe(false);
    expect(toThreadMessages(m, false, false, "csess-1").some((x) => x.id === "helpers-csess-1")).toBe(true);
  });

  test("on a phone in the coding chat the composer draws no wrapped row of its own: no folder row, no mode pill, no level chip (the meta row below owns them)", () => {
    expect("ComposerFooterStart" in threadComponents(true, true)).toBe(false);
    expect(typeof threadComponents(true, false).ComposerFooterStart).toBe("function");
    const data = { modes: [{ id: "ask", label: "Asks first" }, { id: "plan", label: "Plan" }], mode: "ask", quality: { value: "standard" }, facts: ["x"] };
    const phone = phoneComposerModes(data, "ask") as Record<string, unknown>;
    expect((phone.modes as { id: string }[]).map((m) => m.id)).toEqual(["ask"]);
    // N3: the one remaining mode is not drawn as text in the footer row (the meta row's chooser is the one mode label).
    expect((phone.modes as { label: string }[])[0]!.label).toBe("");
    expect("quality" in phone).toBe(false);
    expect("facts" in phone).toBe(false);
  });
});

describe("one status line (N3)", () => {
  test("while the stage line shows (what the agent is doing, with its clock) the plain state word is not repeated beside it", () => {
    const stage = { label: "Thinking", elapsed: "2:40" };
    expect(noticeLine(stateWord("working"), "working", stage)).toBe("");
    expect(noticeLine("Waiting in line", "queued", stage)).toBe("Waiting in line");
    // The live line already says what it waits on; the status row does not say it again.
    expect(noticeLine("Waiting for you", "needs_you", stage)).toBe("");
    expect(noticeLine(stateWord("working"), "working", null)).toBe(stateWord("working"));
  });
  test("a queued turn's place in line is said once, on the working line", () => {
    expect(noticeLine("You are number 2 in line.", "queued", { label: "You are number 2 in line.", elapsed: "0:03" })).toBe("");
  });
});

describe("the composer line never cuts a phrase", () => {
  test("the mode's own placeholder carries the line that fits (the kit shows the mode's, not the field's)", () => {
    const base = { mode: "ask" as const, onMode: () => undefined, tier: "standard" as const, tiers: ["standard" as const], onTier: () => undefined, speaker: { name: "Tessa", voice_id: null } };
    expect(codeComposerModes(base).modes[0]!.placeholder).toBe("Message Tessa. Type @ to point at a file.");
    expect(codeComposerModes({ ...base, line: "Message" }).modes[0]!.placeholder).toBe("Message");
  });
  test("a phone offers the short word then nothing; a wider field offers the whole line first", () => {
    expect(codeFieldCandidates("Message Tessa. Type @ to point at a file.", true)).toEqual(["Message", ""]);
    expect(codeFieldCandidates("Message Tessa. Type @ to point at a file.", false)).toEqual(["Message Tessa. Type @ to point at a file.", "Message", ""]);
    expect(pickFittingPlaceholder(codeFieldCandidates("Message Tessa. Type @ to point at a file.", false), 80, (t) => t.length * 8)).toBe("Message");
  });
});
