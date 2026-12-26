// Review fix 3: the rewind confirm Dialog belongs to the session that asked; switching the open session closes it.
import { afterEach, expect, test } from "bun:test";
import { act, cleanup } from "@testing-library/react";
import { RewindHost, REWIND_EVENT } from "./CodeRewind";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

const realFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

test("a Dialog asked for session A does not show for session B after the session changes", async () => {
  globalThis.fetch = (async () => Response.json({})) as never;
  const view = renderWithQueryClient(<RewindHost sessionId="csess-a" />);
  act(() => { window.dispatchEvent(new CustomEvent(REWIND_EVENT, { detail: { sessionId: "csess-a", messageId: "m1", kind: "rewind" } })); });
  expect(await view.findByRole("dialog")).toBeTruthy();
  view.rerender(<RewindHost sessionId="csess-b" />);
  expect(view.queryByRole("dialog")).toBeNull();
});
