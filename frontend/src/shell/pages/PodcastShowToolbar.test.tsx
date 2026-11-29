import { describe, expect, it } from "bun:test";
import { fireEvent, render, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { PodcastShowToolbar } from "./PodcastShowToolbar";

function Where() { const l = useLocation(); return <output data-testid="where">{l.search}</output>; }

describe("PodcastShowToolbar", () => {
  it("choosing Newest while the address says oldest writes the new order into the address", async () => {
    const view = render(<MemoryRouter initialEntries={[{ pathname: "/apps/podcasts/show", search: "?id=s1&order=oldest", state: { pageState: { id: "s1", order: "oldest" } } }]}><PodcastShowToolbar /><Where /></MemoryRouter>);
    fireEvent.pointerDown(view.getByRole("button", { name: /Sort/ }), { button: 0, ctrlKey: false, pointerType: "mouse" });
    fireEvent.click(await view.findByRole("menuitemradio", { name: "Newest" }));
    await waitFor(() => expect(view.getByTestId("where").textContent).toContain("order=latest"));
  });
});
