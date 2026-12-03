import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { songStatusCard } from "./musicSongStatus";
import type { MusicCard } from "@/lib/musicApi";

afterEach(cleanup);

const STAGES = ["Queued", "Loading", "Planning", "Making", "Mixing", "Finishing"].map((label) => ({ id: label.toLowerCase(), label }));
const card = (patch: Partial<MusicCard>): MusicCard => ({ id: "s1", task: "text2music", state: "running", stage: "making", stage_label: "Making", stages: STAGES, stage_index: 3, progress: 0.4, started_at: Date.now(), title: "Pancakes", ...patch }) as MusicCard;
const show = (patch: Partial<MusicCard>) => render(<ul>{songStatusCard({ card: card(patch), onOpen: () => {} })}</ul>);

describe("songStatusCard steps (kit StepList)", () => {
  test("a song being made lists its stages: earlier ones done, the current one active, later ones pending", () => {
    const view = show({});
    const list = view.container.querySelector('[data-slot="step-list"]');
    expect(list).toBeTruthy();
    const rows = Array.from(list!.querySelectorAll("li"));
    expect(rows.map((row) => row.getAttribute("data-state"))).toEqual(["done", "done", "done", "active", "pending", "pending"]);
    expect(rows[3]!.getAttribute("aria-current")).toBe("step");
    expect(rows[3]!.textContent).toContain("Making");
  });

  test("a song still waiting in the queue, a failed one and a stopped one show no steps", () => {
    for (const patch of [{ state: "queued", stage_index: 0, progress: 0 }, { state: "failed" }, { state: "cancelled" }] as Partial<MusicCard>[]) {
      const view = show(patch);
      expect(view.container.querySelector('[data-slot="step-list"]')).toBeNull();
      cleanup();
    }
  });

  test("a card with no stage list shows no steps", () => {
    expect(show({ stages: [] }).container.querySelector('[data-slot="step-list"]')).toBeNull();
  });
});
