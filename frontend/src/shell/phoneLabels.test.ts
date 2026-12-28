// Phone sheets, menus and popovers: a label where a label does the job, one fact per line, short secondary lines.
import { describe, expect, test } from "bun:test";
import { modeHelp } from "@/apps/code/codeTranscript";
import { MODE_CHOICES } from "@/apps/chat/composerModeLines";
import { codeAgentFixtures, permissionDefs } from "@/shell/composer/composerPick";
import { workerIconOfKind } from "@/shell/composer/workerIcons";

const words = (line: string) => line.trim().split(/\s+/).length;

describe("secondary lines stay short", () => {
  test("a mode line is one short line (a safety line may use five words)", () => {
    for (const mode of ["ask", "auto_edit", "unattended", "measure_first", "plan"] as const) expect(words(modeHelp(mode))).toBeLessThanOrEqual(5);
    for (const def of permissionDefs("Full access lets the agent run any command without asking.")) expect(words(def.line)).toBeLessThanOrEqual(5);
  });
  test("the answer-style lines and the worker notes are four words or fewer", () => {
    for (const choice of MODE_CHOICES) expect(words(choice.line)).toBeLessThanOrEqual(4);
    for (const agent of codeAgentFixtures()) expect(words(agent.note)).toBeLessThanOrEqual(4);
  });
  test("a mode that can act without asking still says so", () => {
    expect(modeHelp("auto_edit").toLowerCase()).toMatch(/without asking|alone|by itself/);
    expect(permissionDefs("Full access lets the agent run any command without asking.").find((d) => d.id === "full_access")?.warning).toContain("without asking");
  });
});

describe("the worker is an icon", () => {
  test("each worker has its own generic icon, no service logo; an unknown one is the code icon", () => {
    expect(workerIconOfKind("local")).toBe("cpu");
    expect(workerIconOfKind("claude_code")).toBe("terminal");
    expect(workerIconOfKind("codex")).toBe("code");
    expect(workerIconOfKind("claude_helper")).toBe("key-round");
    expect(workerIconOfKind(undefined)).toBe("code");
  });
});
