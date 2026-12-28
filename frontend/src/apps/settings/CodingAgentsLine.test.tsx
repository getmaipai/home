// B6: the outside coding agents row says what the readiness check says, in each state, and shows nothing to someone the route refuses.
import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, waitFor } from "@testing-library/react";
import { CodingAgentsLine } from "@/apps/settings/CodingAgentsLine";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

afterEach(cleanup);

function ready(body: unknown, status = 200) {
  const original = globalThis.fetch;
  let asked = 0;
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    if (String(input).endsWith("/api/coding/ready")) { asked++; return Promise.resolve(Response.json(body, { status })); }
    throw new Error(`unstubbed fetch: ${String(input)}`);
  }) as unknown as typeof fetch;
  return { asked: () => asked, restore: () => { globalThis.fetch = original; } };
}
const body = (ok: boolean, say: string) => ({ ready: true, first_missing: null, items: [{ id: "agents", ok, say, who: ok ? "nobody" : "an admin" }] });

describe("the outside coding agents row", () => {
  for (const [ok, word, say] of [[true, "Installed", "The coding component is installed."], [false, "Not installed", "Ask an admin to install the coding component."]] as const) {
    test(word, async () => {
      const stub = ready(body(ok, say));
      try {
        const view = renderWithQueryClient(<CodingAgentsLine />);
        expect(await view.findByText(word)).toBeTruthy();
        expect(view.getByText(say)).toBeTruthy();
        expect(view.queryByRole("button")).toBeNull();
      } finally { stub.restore(); }
    });
  }
  test("a refused read shows nothing", async () => {
    const stub = ready({ error: "no" }, 403);
    try {
      const view = renderWithQueryClient(<CodingAgentsLine />);
      await waitFor(() => expect(stub.asked()).toBeGreaterThan(0));
      expect(view.queryByText("Outside coding agents")).toBeNull();
    } finally { stub.restore(); }
  });
});
