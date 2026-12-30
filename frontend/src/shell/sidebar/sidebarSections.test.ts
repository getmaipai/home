import { describe, expect, test } from "bun:test";
import type { CodeSession } from "@/apps/code/codeApi";
import { tierOptions } from "@/apps/code/NewSession";
import { buildSidebarRows } from "./sidebarRows";

const session = { id: "s1", state: "idle", agent_kind: "local", changes: { files: 0 }, repo: { kind: "hub_folder" }, last_activity_at: "2026-12-30T10:00:00Z" } as unknown as CodeSession;
const threads = [{ id: "a", title: "Dinner plan" }, { id: "b", title: "Fix the lamp", codingSessionId: "s1" }];

describe("chat list sections", () => {
  test("a list with both kinds is labeled Chats and Coding", () => {
    const rows = buildSidebarRows({ threads, sessions: [session], codingOn: true });
    expect(rows.a?.section).toEqual({ label: "Chats", icon: "message-circle", order: 0 });
    expect(rows.b?.section).toEqual({ label: "Coding", icon: "code", order: 1 });
  });

  test("with Coding off, or only plain chats, no section is named", () => {
    expect(buildSidebarRows({ threads, sessions: [session], codingOn: false }).a?.section).toBeUndefined();
    expect(buildSidebarRows({ threads: [threads[0]!], sessions: [], codingOn: true }).a?.section).toBeUndefined();
  });

  test("each level carries its icon", () => {
    expect(tierOptions(["standard", "boost", "max"]).map((t) => t.icon)).toEqual(["gauge", "zap", "brain"]);
  });
});
