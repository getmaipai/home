import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { orderWorkspaceTabs } from "@/shell/chatWorkspacePane";
import { workspaceFooterFacts } from "@/shell/chatWorkspaceFacts";
import { ChatWorkspaceFooterView } from "@/shell/ChatWorkspaceFooter";

afterEach(cleanup);

const session = { mode: "ask", changes: { files: 6, additions: 48, deletions: 12 }, repo: { kind: "github", full_name: "bramble-notes", base_branch: "main", work_branch: "ios-working-build" }, tier: "claude_code" } as never;

describe("right pane tab order", () => {
  test("Changes, Files, Terminal, Plan, Preview lead; the rest follow in their own order", () => {
    const tabs = ["code-notes", "code-plan", "code-preview", "code-terminal", "code-activity", "code-files", "code-changes"].map((id) => ({ id, label: id, content: null }));
    expect(orderWorkspaceTabs(tabs).map((tab) => tab.id)).toEqual(["code-changes", "code-files", "code-terminal", "code-plan", "code-preview", "code-notes", "code-activity"]);
  });
});

describe("status footer facts", () => {
  test("read the session view and the context measure", () => {
    // The footer names the worker as a person says it, never the raw model id the context measure reports.
    const facts = workspaceFooterFacts({ session: { ...(session as object), agent_kind: "claude_code" }, runs_on: { computer: "Indigo Studio", branch: "feature-x" } } as never, { used_tokens: 32_000, window_tokens: 100_000, source: "engine", model_name: "qwen4-35b-a3b-heretic-v2-ud-q4-k-xl" });
    expect(facts).toEqual({ permissionMode: "Asks first", filesChanged: 6, model: "Claude Code", contextPercent: 32, repo: "bramble-notes", branch: "feature-x" });
  });
  test("a missing measure leaves the context and model out instead of inventing them", () => {
    const facts = workspaceFooterFacts({ session } as never, undefined);
    expect(facts.contextPercent).toBeUndefined();
    expect(facts.model).toBeUndefined();
    expect(facts.branch).toBe("ios-working-build");
  });
});

describe("status footer drawer", () => {
  test("shows the facts and collapses to a drawer handle and back", () => {
    const view = render(<ChatWorkspaceFooterView facts={{ permissionMode: "Asks first", filesChanged: 6, model: "Sonnet", contextPercent: 32, repo: "bramble-notes", branch: "main" }} />);
    expect(view.container.querySelector("[data-slot=status-footer]")).not.toBeNull();
    fireEvent.click(view.getByRole("button", { name: /hide status/i }));
    expect(view.container.querySelector("[data-slot=status-footer]")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: /show status/i }));
    expect(view.container.querySelector("[data-slot=status-footer]")).not.toBeNull();
  });
});

describe("status line placement", () => {
  // The picker row is drawn above the status row (I5): words hung from the top of the footer landed on it.
  test("the activity words and the fold handle hang from the status row at the bottom", () => {
    const view = render(<ChatWorkspaceFooterView facts={{ filesChanged: 1, model: "Local coder" }} activity="1 turn, 2 min" />);
    for (const el of [view.container.querySelector('[data-slot="status-activity"]')!, view.getByRole("button").parentElement!]) {
      expect(el.className).toContain("bottom-0");
      expect(el.className).not.toContain("top-0");
    }
  });
});
