import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { MAIN_LANDMARK_ID, MainLandmarkFocus, SkipToMainLink } from "@/shell/ShellA11y";

afterEach(cleanup);

function Shell({ field }: { field?: boolean }) {
  const navigate = useNavigate();
  return <>
    <SkipToMainLink />
    <MainLandmarkFocus />
    <nav><button data-testid="rail" onClick={() => navigate("/next")}>Next</button></nav>
    <main data-slot="rail-workspace">
      {field ? <input data-testid="field" /> : null}
      <Routes>
        <Route path="/" element={<h1>First page</h1>} />
        <Route path="/next" element={<h1>Second page</h1>} />
        <Route path="/bare" element={<p>No heading</p>} />
      </Routes>
    </main>
  </>;
}
const mount = (field = false) => render(<MemoryRouter><Shell field={field} /></MemoryRouter>);

test("the skip link is the first tab stop, hidden until focused, and targets the main landmark", () => {
  const view = mount();
  const first = document.querySelector<HTMLElement>("a[href], button, input, [tabindex='0']")!;
  expect(first.getAttribute("href")).toBe(`#${MAIN_LANDMARK_ID}`);
  expect(first.textContent).toBe("Skip to main content");
  expect(first.className).toContain("sr-only");
  expect(first.className).toContain("focus:not-sr-only");
  const main = view.container.querySelector("main")!;
  expect(main.id).toBe(MAIN_LANDMARK_ID);
  fireEvent.click(first);
  expect(document.activeElement).toBe(main);
});

test("the first render does not take focus", () => {
  mount();
  expect(document.activeElement).toBe(document.body);
});

test("a route change moves focus to the page's main heading", () => {
  const view = mount();
  fireEvent.click(view.getByTestId("rail"));
  const heading = view.getByText("Second page");
  expect(document.activeElement).toBe(heading);
  expect(heading.getAttribute("tabindex")).toBe("-1");
});

test("a page without a heading falls back to the main landmark", () => {
  function Go() {
    const navigate = useNavigate();
    return <button onClick={() => navigate("/bare")}>go</button>;
  }
  const view = render(<MemoryRouter><SkipToMainLink /><MainLandmarkFocus /><Go /><main data-slot="rail-workspace"><Routes><Route path="/bare" element={<p>No heading</p>} /><Route path="/" element={null} /></Routes></main></MemoryRouter>);
  fireEvent.click(view.getByText("go"));
  const main = view.container.querySelector("main")!;
  expect(document.activeElement).toBe(main);
  expect(main.getAttribute("tabindex")).toBe("-1");
});

test("a route change does not steal focus from a field that persists", () => {
  const view = mount(true);
  const field = view.getByTestId("field");
  field.focus();
  fireEvent.click(view.getByTestId("rail"), {});
  expect(document.activeElement).toBe(field);
});
