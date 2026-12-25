// CODE-UX-03: a Code session that finishes or asks for approval while another session or tab is open raises the tab title and, only when the person
// already allowed notifications, a browser notification that says nothing about the work. The hook never asks for permission.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, cleanup, render } from "@testing-library/react";
import { attentionCount, attentionEvents, useCodeAttention } from "./useCodeAttention";
import type { CodeSession } from "./codeApi";

const row = (id: string, over: Partial<CodeSession> = {}): CodeSession => ({ id, title: `Secret work ${id}`, repo: { kind: "none", base_branch: "main", work_branch: "w" }, mode: "ask", state: "idle", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-11-22T09:00:00", pinned_at: null, archived_at: null, unread: false, ...over });

describe("attentionEvents", () => {
  test("a session that settles or asks while another is open is an event; the open session and quiet changes are not", () => {
    const before = [row("a", { state: "working" }), row("b", { state: "working" }), row("c", { state: "working" })];
    const after = [row("a", { state: "done" }), row("b", { state: "needs_you" }), row("c", { state: "working" })];
    expect(attentionEvents(before, after, "z", false).map((e) => [e.id, e.kind])).toEqual([["a", "finished"], ["b", "needs_you"]]);
    expect(attentionEvents(before, after, "a", false).map((e) => e.id)).toEqual(["b"]);
    expect(attentionEvents(before, after, "a", true).map((e) => e.id)).toEqual(["a", "b"]);
    expect(attentionEvents(after, after, undefined, false)).toEqual([]);
  });
  test("a failed or blocked session says it stopped", () => {
    expect(attentionEvents([row("a", { state: "working" })], [row("a", { state: "failed" })], undefined, false)[0]?.kind).toBe("stopped");
  });
});

describe("attentionCount", () => {
  test("counts sessions that wait on you or finished unseen, not the one in view", () => {
    const rows = [row("a", { state: "needs_you" }), row("b", { unread: true }), row("c"), row("d", { state: "needs_you", archived_at: "2026-11-22T10:00:00" })];
    expect(attentionCount(rows, "z", false)).toBe(2);
    expect(attentionCount(rows, "a", false)).toBe(1);
    expect(attentionCount(rows, "a", true)).toBe(2);
  });
});

describe("useCodeAttention", () => {
  const shown: { text: string; options: NotificationOptions | undefined }[] = [];
  let requested = 0;
  const install = (permission: NotificationPermission) => {
    class Fake { static permission = permission; static requestPermission = async () => { requested += 1; return permission; }; constructor(text: string, options?: NotificationOptions) { shown.push({ text, options }); } }
    (globalThis as unknown as { Notification: unknown }).Notification = Fake;
  };
  function Probe({ rows, id }: { rows: CodeSession[]; id: string | undefined }) { useCodeAttention(rows, id); return null; }
  beforeEach(() => { shown.length = 0; requested = 0; document.title = "Code - MaiPai Home"; });
  afterEach(() => { cleanup(); delete (globalThis as { Notification?: unknown }).Notification; });

  test("raises the tab title count and one plain notification when allowed", () => {
    install("granted");
    const { rerender, unmount } = render(<Probe rows={[row("a", { state: "working" }), row("b")]} id="b" />);
    expect(document.title).toBe("Code - MaiPai Home");
    rerender(<Probe rows={[row("a", { state: "done", unread: true }), row("b")]} id="b" />);
    expect(document.title).toBe("(1) Code - MaiPai Home");
    expect(shown.map((n) => n.text)).toEqual(["A session finished"]);
    expect(JSON.stringify(shown)).not.toContain("Secret");
    unmount();
    expect(document.title).toBe("Code - MaiPai Home");
  });
  test("keeps the count when the shell rewrites the title", async () => {
    install("granted");
    render(<Probe rows={[row("a", { state: "needs_you" })]} id={undefined} />);
    expect(document.title).toBe("(1) Code - MaiPai Home");
    await act(async () => { document.title = "Chat - MaiPai Home"; await new Promise((r) => setTimeout(r, 10)); });
    expect(document.title).toBe("(1) Chat - MaiPai Home");
  });
  test("no notification without permission, and permission is never requested", () => {
    install("default");
    const { rerender } = render(<Probe rows={[row("a", { state: "working" })]} id={undefined} />);
    rerender(<Probe rows={[row("a", { state: "needs_you" })]} id={undefined} />);
    expect(shown).toEqual([]);
    expect(requested).toBe(0);
    expect(document.title).toBe("(1) Code - MaiPai Home");
  });
});
