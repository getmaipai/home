import { afterEach, describe, expect, test } from "bun:test";
import { cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { AssistantRuntimeProvider, useLocalRuntime, type ChatModelAdapter } from "@assistant-ui/react";
import { ChatThread } from "@/apps/chat/ChatThread";
import type { CodeSession } from "@/apps/code/codeApi";
import { buildSidebarRows } from "@/shell/sidebar/sidebarRows";
import { renderWithQueryClient } from "../../tests/renderWithQueryClient";

afterEach(cleanup);

const session = (id: string, over: Partial<CodeSession> = {}): CodeSession => ({ id, title: id, repo: { kind: "hub_folder", path: "projects/clover-site", base_branch: "main", work_branch: "w" }, mode: "ask", state: "idle", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: new Date(2026, 9, 6, 9, 0).toISOString(), agent_kind: "local", ...over });

describe("a finished conversation row carries a done mark", () => {
  const rows = (over: Partial<CodeSession>) => buildSidebarRows({ threads: [{ id: "t", codingSessionId: "s" }], sessions: [session("s", over)], codingOn: true });

  test("a done session is marked done", () => expect(rows({ state: "done" }).t?.badge).toBe("done"));
  test("an idle or working session is not", () => {
    expect(rows({ state: "idle" }).t?.badge).toBeUndefined();
    expect(rows({ state: "working" }).t?.badge).toBeUndefined();
  });
  test("work waiting on the owner outranks done", () => expect(rows({ state: "done", reviews_waiting: 1 }).t?.badge).toBe("needs_you"));
});

const NOOP: ChatModelAdapter = { run: async function* () { /* seeded */ } };

function Harness() {
  const runtime = useLocalRuntime(NOOP, { initialMessages: [{ role: "user", content: "Morning", createdAt: new Date(2026, 9, 6, 8, 0) }] });
  return <AssistantRuntimeProvider runtime={runtime}><ChatThread /></AssistantRuntimeProvider>;
}

test("the line between sections of a transcript is a plain centered label", async () => {
  const view = renderWithQueryClient(<MemoryRouter><Harness /></MemoryRouter>);
  const line = await view.findByRole("separator");
  expect(line.getAttribute("data-variant")).toBe("plain");
  expect(line.querySelectorAll("span")).toHaveLength(1);
});
