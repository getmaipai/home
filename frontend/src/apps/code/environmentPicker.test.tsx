// CODE-UX-02 (N1): the environment pick on the New session screen. Two environments show a kit dropdown on the quiet line under the composer and the chosen id goes into the create call; one environment leaves the screen as it is now.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { codeApi } from "./codeApi";
import { NewSession } from "./NewSession";
import type { CodeSession } from "./codeApi";

const session = (over: Partial<CodeSession>): CodeSession => ({
  id: "csess-aaaaaa", title: "Fix the thermostat", repo: { kind: "none", base_branch: "main", work_branch: "w" }, mode: "ask", state: "idle", tier: "standard",
  changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-15T10:00:00Z", ...over,
});

/** Two environments this person may use: the household default and one more. */
const twoEnvironments = {
  environments: [
    { id: "cenv-default", name: "Default", computer: "studio" },
    { id: "cenv-labbox", name: "Lab box", computer: "studio" },
  ],
  default_id: "cenv-default",
};
/** One environment: the screen looks as it does today. */
const oneEnvironment = { environments: [{ id: "cenv-default", name: "Default", computer: "studio" }], default_id: "cenv-default" };

let environmentsReply: typeof twoEnvironments = twoEnvironments;
let posted: { environment_id?: string } = {};

const realFetch = globalThis.fetch;
beforeEach(() => {
  posted = {};
  environmentsReply = twoEnvironments;
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input); const method = init?.method ?? "GET";
    if (url.endsWith("/api/code/sessions/environments")) return Promise.resolve(Response.json(environmentsReply));
    if (url.endsWith("/api/code/sessions/tiers")) return Promise.resolve(Response.json({ tiers: ["standard"], last: "standard" }));
    if (url.endsWith("/api/code/readiness")) return Promise.resolve(Response.json({ ready: true, reason: "ready", line: null, can_fix: true, computer: "studio" }));
    if (url.endsWith("/api/coding/ready")) return Promise.resolve(Response.json({ ready: false, first_missing: null, items: [] }));
    if (url.endsWith("/git-connections")) return Promise.resolve(Response.json({ connections: [] }));
    if (url.endsWith("/api/code/sessions") && method === "POST") { posted = JSON.parse(String(init?.body)) as typeof posted; return Promise.resolve(Response.json(session({}), { status: 201 })); }
    if (url.endsWith("/api/code/sessions")) return Promise.resolve(Response.json([]));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

const openPage = () => renderWithQueryClient(<MemoryRouter initialEntries={["/apps/code"]}><NewSession /></MemoryRouter>);
const send = async (text: string) => {
  const box = await waitFor(() => {
    const el = document.querySelector("textarea") as HTMLTextAreaElement | null;
    if (!el) throw new Error("no composer box");
    return el;
  });
  fireEvent.change(box, { target: { value: text } });
  fireEvent.keyDown(box, { key: "Enter" });
};

describe("CODE-UX-02: the environment pick on New session", () => {
  test("two environments show the dropdown on the quiet line and the chosen id is sent", async () => {
    openPage();
    const trigger = await waitFor(() => {
      const el = document.querySelector('[aria-label="Environment"]');
      if (!el) throw new Error("no environment picker yet");
      return el as HTMLElement;
    });
    fireEvent.click(trigger);
    await act(async () => fireEvent.click(await within(document.body).findByRole("option", { name: "Lab box" })));
    await send("Fix the thermostat");
    await waitFor(() => expect(posted.environment_id).toBe("cenv-labbox"));
  });
  test("with nothing chosen the default environment goes in", async () => {
    openPage();
    await send("Fix the thermostat");
    await waitFor(() => expect(posted.environment_id).toBe("cenv-default"));
  });
  test("one environment leaves the screen as it is: no menu, the default goes in", async () => {
    environmentsReply = oneEnvironment;
    openPage();
    await send("Fix the thermostat");
    await waitFor(() => expect(posted.environment_id).toBe("cenv-default"));
    expect(document.querySelector('[aria-label="Environment"]')).toBeNull();
    expect(within(document.body).getByRole("button", { name: "Folder" })).toBeTruthy();
  });
  test("the api client asks for the environments list", async () => {
    const calls: string[] = [];
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      calls.push(String(input));
      return Promise.resolve(Response.json(twoEnvironments));
    }) as unknown as typeof fetch;
    const reply = await codeApi.environments();
    expect(calls).toContain("/api/code/sessions/environments");
    expect(reply.default_id).toBe("cenv-default");
    expect(reply.environments.map((e) => e.id)).toEqual(["cenv-default", "cenv-labbox"]);
  });
});