// IMMERSIVE-01: the Back button floats over the phone Now Playing screen only.
import { afterEach, expect, test } from "bun:test";
import { act, cleanup, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ImmersivePlayerBack } from "@/shell/ImmersivePlayerBack";

afterEach(() => { cleanup(); document.body.querySelectorAll("[data-test-immersive]").forEach((n) => n.remove()); });

test("no Back button without an immersive player, and none on a wide screen", async () => {
  const view = render(<MemoryRouter><ImmersivePlayerBack /></MemoryRouter>);
  expect(view.container.querySelector('[data-slot="immersive-back"]')).toBeNull();
  const player = document.createElement("div");
  player.setAttribute("data-slot", "player"); player.setAttribute("data-immersive", "true"); player.setAttribute("data-test-immersive", "");
  await act(async () => { document.body.appendChild(player); await new Promise((r) => setTimeout(r, 0)); });
  // The test environment has no phone-width media query match, so the button stays away.
  expect(view.container.querySelector('[data-slot="immersive-back"]')).toBeNull();
});
