import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { RouteMainFocus } from "@/shell/Routes";

afterEach(cleanup);

function Shell() {
  const navigate = useNavigate();
  return <><RouteMainFocus /><main data-slot="rail-workspace"><Routes><Route path="/one" element={<button onClick={() => navigate("/two")}>Go</button>} /><Route path="/two" element={<input aria-label="New page field" autoFocus />} /></Routes></main></>;
}

test("skip link focuses the route main workspace", async () => {
  const view = render(<MemoryRouter initialEntries={["/one"]}><Shell /></MemoryRouter>);
  const skip = view.getByRole("link", { name: "Skip to content" });
  fireEvent.click(skip);
  await waitFor(() => expect(document.activeElement?.id).toBe("route-main"));
});

test("route changes focus main only when the new page did not focus a field", async () => {
  const view = render(<MemoryRouter initialEntries={["/one"]}><Shell /></MemoryRouter>);
  fireEvent.click(view.getByRole("button", { name: "Go" }));
  await waitFor(() => expect(document.activeElement).toBe(view.getByRole("textbox", { name: "New page field" })));
});
