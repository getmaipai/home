// UI-SPEED-05: Home and Chat are their own chunks now; loaded here up front so a test never waits on a chunk.
import "@/shell/pages/ChatPage";
import "@/shell/pages/DashboardPage";
import { afterEach, expect, test } from "bun:test";
import { cleanup } from "@testing-library/react";
import { renderWithQueryClient as render } from "../../tests/renderWithQueryClient";
import { MemoryRouter, useLocation } from "react-router-dom";
import { Routes } from "@/shell/Routes";
import { pathAfterSignIn } from "@/shell/returnAfterSignIn";

afterEach(() => cleanup());

function Probe({ seen }: { seen: { path: string; state: unknown } }) {
  const location = useLocation();
  seen.path = location.pathname; seen.state = location.state;
  return null;
}

test("a signed-out visit to a page lands on sign-in remembering the page", () => {
  const seen = { path: "", state: undefined as unknown };
  render(<MemoryRouter initialEntries={["/files?folder=taxes"]}><Routes person={null} onSignedIn={() => {}} /><Probe seen={seen} /></MemoryRouter>);
  expect(seen.path).toBe("/sign-in");
  expect(pathAfterSignIn(seen.state)).toBe("/files?folder=taxes");
});

test("only a plain in-app path is returned to", () => {
  expect(pathAfterSignIn(undefined)).toBe("/");
  expect(pathAfterSignIn({ from: "https://evil.example/x" })).toBe("/");
  expect(pathAfterSignIn({ from: "//evil.example" })).toBe("/");
  expect(pathAfterSignIn({ from: "/sign-in" })).toBe("/");
  expect(pathAfterSignIn({ from: "/chat?conversation=c1" })).toBe("/chat?conversation=c1");
});

test("a backslash path is not an in-app path", () => {
  expect(pathAfterSignIn({ from: "/\\evil.example" })).toBe("/");
  expect(pathAfterSignIn({ from: "/sign-in?x=1" })).toBe("/");
});
