// The Code file panel: one tree with All files / Changed and a filter, several open files, markdown rendered or as source, copy, download,
// ask about the file, and a line that says when the opened file is not the one clicked.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, within } from "@testing-library/react";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { FilesTab } from "./FilesTab";
import { MENTION_EVENT, type MentionRequest } from "./composerMention";
import type { CodeSession } from "./codeApi";

const realFetch = globalThis.fetch;
const session = { id: "csess-abc123", changes: { files: 1, additions: 2, deletions: 0 }, last_activity_at: "2027-01-01T00:00:00Z" } as unknown as CodeSession;
const entries = [
  { path: "docs", name: "docs", depth: 0, kind: "folder" },
  { path: "docs/guide.md", name: "guide.md", depth: 1, kind: "file" },
  { path: "main.ts", name: "main.ts", depth: 0, kind: "file" },
];
const contents: Record<string, { content: string; resolved: string }> = {
  "docs/guide.md": { content: "# Guide heading\n", resolved: "docs/guide.md" },
  "main.ts": { content: "export const a = 1;\n", resolved: "lib/main.ts" },
};

beforeEach(() => {
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://x");
    if (url.pathname.endsWith("/files")) return Promise.resolve(Response.json({ entries, truncated: false }));
    if (url.pathname.endsWith("/changes")) return Promise.resolve(Response.json({ available: true, files: [{ path: "main.ts", additions: 2, deletions: 0, binary: false }], diff: "", truncated: false }));
    if (url.pathname.endsWith("/file")) { const path = url.searchParams.get("path")!; return Promise.resolve(Response.json({ path, ...contents[path] })); }
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

const open = () => renderWithQueryClient(<FilesTab session={session} activity={{ commands: [], files: [] }} />);
const pick = async (view: ReturnType<typeof open>, name: string) => fireEvent.click(await view.findByRole("treeitem", { name: new RegExp(name) }));

describe("the file panel", () => {
  test("a filter narrows the tree", async () => {
    const view = open();
    await view.findByRole("treeitem", { name: /guide\.md/ });
    fireEvent.change(view.getByRole("searchbox", { name: "Filter files" }), { target: { value: "main" } });
    expect(view.queryByRole("treeitem", { name: /guide\.md/ })).toBeNull();
    expect(view.getByRole("treeitem", { name: /main\.ts/ })).toBeTruthy();
    fireEvent.change(view.getByRole("searchbox", { name: "Filter files" }), { target: { value: "zzz" } });
    expect(view.getByText("No file matches.")).toBeTruthy();
  });

  test("Changed shows only the changed files", async () => {
    const view = open();
    await view.findByRole("treeitem", { name: /guide\.md/ });
    fireEvent.click(view.getByRole("radio", { name: "Changed" }));
    expect(await view.findByRole("treeitem", { name: /main\.ts/ })).toBeTruthy();
    expect(view.queryByRole("treeitem", { name: /guide\.md/ })).toBeNull();
    expect(view.getByText("1 file changed")).toBeTruthy();
  });

  test("opened files stay as tabs and close", async () => {
    const view = open();
    await pick(view, "guide\\.md");
    await pick(view, "main\\.ts");
    expect(view.getAllByRole("tab").map((t) => t.textContent)).toEqual(["guide.md", "main.ts"]);
    expect(view.getByRole("tab", { name: "main.ts" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.click(view.getByRole("button", { name: "Close file" }));
    expect(view.getAllByRole("tab").map((t) => t.textContent)).toEqual(["guide.md"]);
  });

  test("markdown opens rendered and switches to its source", async () => {
    const view = open();
    await pick(view, "guide\\.md");
    expect(await view.findByRole("heading", { name: "Guide heading" })).toBeTruthy();
    fireEvent.click(view.getByRole("radio", { name: "Source" }));
    expect(view.queryByRole("heading", { name: "Guide heading" })).toBeNull();
    expect(view.container.querySelector('[data-slot="code-view"]')?.textContent).toContain("# Guide heading");
  });

  test("copy, download and ask about the file", async () => {
    const written: string[] = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: (text: string) => { written.push(text); return Promise.resolve(); } } });
    const asked: MentionRequest[] = [];
    const hear = (event: Event) => asked.push((event as CustomEvent<MentionRequest>).detail);
    window.addEventListener(MENTION_EVENT, hear);
    const view = open();
    await pick(view, "main\\.ts");
    fireEvent.click(await view.findByRole("button", { name: "Copy" }));
    expect(written).toEqual(["export const a = 1;\n"]);
    expect(view.getByRole("link", { name: "Download" }).getAttribute("href")).toBe("/api/code/sessions/csess-abc123/file/download?path=main.ts");
    fireEvent.click(view.getByRole("button", { name: "Ask about this file" }));
    window.removeEventListener(MENTION_EVENT, hear);
    expect(asked).toEqual([{ sessionId: "csess-abc123", path: "main.ts" }]);
  });

  test("the path line warns when the opened file is not the one clicked", async () => {
    const view = open();
    await pick(view, "guide\\.md");
    const line = await view.findByTestId("code-file-path");
    expect(line.textContent).toBe("docs/guide.md");
    await pick(view, "main\\.ts");
    expect((await view.findByText(/This is not the path you picked/)).textContent).toContain("lib/main.ts");
  });

  test("a file the agent named outside the folder says so and is not read", async () => {
    const view = renderWithQueryClient(<FilesTab session={session} activity={{ commands: [], files: ["/etc/hosts"] }} />);
    fireEvent.click(await view.findByRole("radio", { name: "Changed" }));
    fireEvent.click(await within(view.container).findByRole("treeitem", { name: /etc\/hosts/ }));
    expect(view.getByText(/outside the session's folder/)).toBeTruthy();
    expect((globalThis.fetch as unknown as ReturnType<typeof mock>).mock.calls.some(([u]) => String(u).includes("hosts"))).toBe(false);
  });
});

describe("a folder too big for the tree", () => {
  test("the filter searches the whole folder and shows what the tree left out", async () => {
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://x");
      if (url.pathname.endsWith("/files/search")) return Promise.resolve(Response.json({ entries: url.searchParams.get("q") === "needle" ? [{ path: "far/needle.ts", name: "needle.ts", depth: 1, kind: "file" }] : [], truncated: false }));
      if (url.pathname.endsWith("/files")) return Promise.resolve(Response.json({ entries, truncated: true }));
      return Promise.resolve(Response.json({ available: false, files: [], diff: "", truncated: false }));
    }) as unknown as typeof fetch;
    const view = open();
    await view.findByRole("treeitem", { name: /guide\.md/ });
    fireEvent.change(view.getByRole("searchbox", { name: "Filter files" }), { target: { value: "needle" } });
    expect(await view.findByRole("treeitem", { name: /needle\.ts/ })).toBeTruthy();
  });
});

describe("previews", () => {
  const answer = (paths: string[]) => {
    const asked: string[] = [];
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://x");
      asked.push(url.pathname.split("/").slice(4).join("/"));
      if (url.pathname.endsWith("/files")) return Promise.resolve(Response.json({ entries: paths.map((path) => ({ path, name: path, depth: 0, kind: "file" })), truncated: false }));
      if (url.pathname.endsWith("/file/preview")) return Promise.resolve(new Response(url.searchParams.get("path") === "a.html" ? "<p>still</p>" : "bytes"));
      if (url.pathname.endsWith("/file")) return Promise.resolve(Response.json({ path: "a.html", resolved: "a.html", content: "<p>source</p>" }));
      return Promise.resolve(Response.json({ available: false, files: [], diff: "", truncated: false }));
    }) as unknown as typeof fetch;
    return asked;
  };

  test("a picture is drawn from its bytes and no text is asked for", async () => {
    const asked = answer(["a.png"]);
    const view = open();
    await pick(view, "a\\.png");
    expect(((await view.findByRole("img", { name: "a.png" })) as HTMLImageElement).src).toMatch(/^blob:/);
    expect(asked).not.toContain("file");
  });

  test("HTML sits in a frame with an empty sandbox, and its source is one tap away", async () => {
    answer(["a.html"]);
    const view = open();
    await pick(view, "a\\.html");
    const frame = await view.findByTitle("Preview of a.html");
    expect(frame.getAttribute("sandbox")).toBe("");
    expect(frame.getAttribute("srcdoc")).toBe("<p>still</p>");
    fireEvent.click(await view.findByRole("radio", { name: "Source" }));
    expect(view.queryByTitle("Preview of a.html")).toBeNull();
  });

  test("the PDF reader, which covers the screen on a phone, has a way back", async () => {
    answer(["a.pdf"]);
    const view = open();
    await pick(view, "a\\.pdf");
    fireEvent.click(await view.findByRole("button", { name: "Close reader" }));
    expect(view.queryByRole("region", { name: "a.pdf" })).toBeNull();
  });
});
