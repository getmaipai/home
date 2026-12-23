// CODE-03: the line under "Sites the coding helper may reach" says what the engine says, and never claims more.
import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup } from "@testing-library/react";
import { CodingNetworkLine } from "@/apps/settings/CodingNetworkLine";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

afterEach(cleanup);

function ready(body: unknown, status = 200) {
  const original = globalThis.fetch;
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    if (String(input).endsWith("/api/coding/ready")) return Promise.resolve(Response.json(body, { status }));
    throw new Error(`unstubbed fetch: ${String(input)}`);
  }) as unknown as typeof fetch;
  return () => { globalThis.fetch = original; };
}

describe("the sites line", () => {
  test("sites saved but not enforced by the engine say exactly that", async () => {
    const restore = ready({ ready: true, first_missing: null, network_allowlist: { hosts: ["pypi.org"], state: "not_enforced", say: "ignored server words" } });
    try {
      const view = renderWithQueryClient(<CodingNetworkLine />);
      expect(await view.findByText("Not enforced yet by this engine")).toBeTruthy();
      expect(view.getByText(/the coding helper still has no network/i)).toBeTruthy();
      expect(view.queryByText(/may reach only/i)).toBeNull();
    } finally { restore(); }
  });
  test("an engine that enforces the list is named as doing so, with the sites", async () => {
    const restore = ready({ ready: true, first_missing: null, network_allowlist: { hosts: ["pypi.org", "registry.npmjs.org"], state: "enforced", say: "x" } });
    try {
      const view = renderWithQueryClient(<CodingNetworkLine />);
      expect(await view.findByText("Enforced by the engine")).toBeTruthy();
      expect(view.getByText("pypi.org, registry.npmjs.org")).toBeTruthy();
    } finally { restore(); }
  });
  test("an empty list says the helper has no network", async () => {
    const restore = ready({ ready: true, first_missing: null, network_allowlist: { hosts: [], state: "none", say: "x" } });
    try {
      const view = renderWithQueryClient(<CodingNetworkLine />);
      expect(await view.findByText("No sites allowed. The coding helper has no network.")).toBeTruthy();
    } finally { restore(); }
  });
  test("an engine that cannot be asked claims nothing", async () => {
    const restore = ready({ ready: false, first_missing: null, network_allowlist: { hosts: ["pypi.org"], state: "unknown", say: "x" } });
    try {
      const view = renderWithQueryClient(<CodingNetworkLine />);
      expect(await view.findByText("Not confirmed right now")).toBeTruthy();
      expect(view.queryByText("Enforced by the engine")).toBeNull();
    } finally { restore(); }
  });
  test("an empty {} reply from an older Home renders no claim and does not throw", async () => {
    const restore = ready({});
    try {
      const view = renderWithQueryClient(<CodingNetworkLine />);
      expect(await view.findByText("No sites allowed. The coding helper has no network.")).toBeTruthy();
      expect(view.queryByText("Enforced by the engine")).toBeNull();
    } finally { restore(); }
  });
});
