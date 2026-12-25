// W3-G: the Runs in sheet lists what the session allows and Remove takes one back, against the hub's allowance routes.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import type { CodeSession } from "./codeApi";
import { PermissionSheet } from "./PermissionSheet";

const realFetch = globalThis.fetch;
let calls: string[] = [];
let listed: { id: string; effect: string; detail: string }[] = [];
let failList = false;
const session = { id: "csess-abc123", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, mode: "ask" } as unknown as CodeSession;
beforeEach(() => {
  calls = []; failList = false;
  listed = [{ id: "callow-aaa111", effect: "command", detail: "make lint" }, { id: "callow-bbb222", effect: "file_write", detail: "src/thermostat.ts" }];
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input); const method = init?.method ?? "GET"; calls.push(`${method} ${path}`);
    if (method === "DELETE") { listed = listed.filter((a) => !path.endsWith(a.id)); return Promise.resolve(Response.json({ ok: true })); }
    if (failList) return Promise.resolve(Response.json({ error: "no" }, { status: 500 }));
    return Promise.resolve(Response.json(listed));
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

describe("the Runs in sheet", () => {
  test("lists the allowances and Remove takes one back, leaving the rest", async () => {
    renderWithQueryClient(<PermissionSheet open onOpenChange={() => undefined} session={session} isPhone={false} />);
    const body = within(document.body);
    expect(await body.findByText("make lint")).toBeTruthy();
    expect(body.getByText("src/thermostat.ts")).toBeTruthy();
    fireEvent.click(body.getAllByRole("button", { name: "Remove allowance" })[0]!);
    await waitFor(() => expect(body.queryByText("make lint")).toBeNull());
    expect(body.getByText("src/thermostat.ts")).toBeTruthy();
    expect(calls).toContain("DELETE /api/code/sessions/csess-abc123/allowances/callow-aaa111");
  });

  test("nothing allowed says so, and an unreadable list says what to do", async () => {
    listed = [];
    const first = renderWithQueryClient(<PermissionSheet open onOpenChange={() => undefined} session={session} isPhone />);
    expect(await within(document.body).findByText("Nothing yet.")).toBeTruthy();
    first.unmount(); cleanup();
    failList = true;
    renderWithQueryClient(<PermissionSheet open onOpenChange={() => undefined} session={session} isPhone={false} />);
    expect(await within(document.body).findByText(/Could not read what this session allows|no/)).toBeTruthy();
  });

  test("each allowance row stacks on a phone: the details wrap and the remove button keeps its own line", async () => {
    renderWithQueryClient(<PermissionSheet open onOpenChange={() => undefined} session={session} isPhone />);
    const body = within(document.body);
    const detail = await body.findByText("make lint");
    expect(detail.className).not.toContain("truncate");
    expect(detail.className).toContain("wrap-anywhere");
    expect(detail.className).toContain("min-w-0");
    const row = detail.parentElement as HTMLElement;
    expect(row.className).toContain("flex-col");
    expect(row.className).toContain("items-start");
    const button = body.getAllByRole("button", { name: "Remove allowance" })[0]!;
    expect((button.parentElement as HTMLElement).className).toContain("shrink-0");
  });
});
