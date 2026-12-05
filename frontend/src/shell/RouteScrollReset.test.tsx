import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { RouteScrollReset } from "@/shell/RouteScrollReset";

afterEach(() => {
  cleanup();
  window.scrollTo = originalScrollTo;
});

const originalScrollTo = window.scrollTo;

function NavigateTo({ to }: { to: string }) {
  const navigate = useNavigate();
  return <button onClick={() => navigate(to)}>Next</button>;
}

function BackButton() {
  const navigate = useNavigate();
  return <button onClick={() => navigate(-1)}>Back</button>;
}

test("resets scroll on route navigation and preserves it on browser back", () => {
  const scrollTo = Object.assign(() => {}, { calls: [] as number[][] });
  window.scrollTo = ((...args: number[]) => scrollTo.calls.push(args)) as unknown as typeof window.scrollTo;
  render(<MemoryRouter initialEntries={["/start"]}><RouteScrollReset /><Routes>
    <Route path="/start" element={<NavigateTo to="/media" />} />
    <Route path="/media" element={<NavigateTo to="/other" />} />
    <Route path="/other" element={<BackButton />} />
  </Routes></MemoryRouter>);

  fireEvent.click(document.querySelector("button")!);
  expect(scrollTo.calls).toEqual([[0, 0]]);
  fireEvent.click(document.querySelector("button")!);
  expect(scrollTo.calls).toEqual([[0, 0], [0, 0]]);
  fireEvent.click(document.querySelector("button")!);
  expect(scrollTo.calls).toEqual([[0, 0], [0, 0]]);
});
