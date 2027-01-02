import { afterEach, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { YouTubeConnections } from "./YouTubeConnections";

const realFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

test("shows each exit, what each job uses now and the admin's own choice", async () => {
  globalThis.fetch = (async (input: string | URL | Request) => {
    if (String(input).endsWith("/youtube/exits")) return Response.json({
      exits: [{ id: "direct", name: "direct", state: "resting", resting_until: "2027-01-02T12:00:00.000Z", today: 12 }, { id: "route_one", name: "one", state: "healthy", resting_until: null, today: 3 }],
      jobs: [{ job: "youtube", exit: "one", strict: false }],
    });
    return Response.json({ rules: [] });
  }) as typeof fetch;
  const screen = render(<YouTubeConnections person={{ role: "owner" } as never} onPersonChange={() => undefined} />);
  expect(await screen.findByText("Now using one")).toBeTruthy();
  expect(screen.getByText(/resting until/)).toBeTruthy();
  expect(screen.getByRole("combobox", { name: "Watching and searching" }).textContent).toContain("Automatic");
});
