import { beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { owner, child } from "./support/testAuth";
import { composerHintItem, fillComposerDefaults, resolveComposerHint } from "@/lib/composerHint";
import { getAppPage } from "@/lib/apps";
import { composeShotPrompt } from "@/lib/media/shotCard";
import { listFragments } from "@/lib/media/templates";
import type { PersonRow } from "@/types";
import { flatBody } from "./support/createPage";
type AnyChip = { state: string; label: string; group?: string; icon?: string; icon_only?: boolean; options?: Array<{ value: string | number; label: string; icon?: string }> };

beforeEach(() => resetDb());

describe("Video shot card chips", () => {
  test("Video Create exposes each shot-card group with its catalog options", async () => {
    const { row } = await owner();
    const page = getAppPage(row, "video", "create");
    expect(page.ok).toBe(true);
    if (!page.ok) return;
    const bar = ((page.value as { body: Array<{ type: string; chips?: Array<{ state: string; label: string; group: string; icon: string; options: Array<{ value: string; label: string }> }> }> }).body.flatMap((n: any) => n.type === "split_view" ? [...n.aside, ...n.main.flatMap((m: any) => m.type === "tabs" ? m.tabs[0].body : [m])] : [n]) as any[]).find((item: any) => item.type === "prompt_bar") as { chips: Array<AnyChip & { options: Array<{ value: string | number; label: string; icon?: string }> }> };
    const expected = { framing: ["Framing", 9], camera: ["Camera", 7], lens: ["Lens", 8], light: ["Light", 17], film_stock: ["Film stock", 6], look: ["Look", 8] } as const; // capChips drops the Grade card first when the bar is over the 16 chip cap (videoCreateApp.ts), so it is not served
    for (const [group, count] of Object.entries(expected)) {
      const chip = bar.chips!.find((item) => item.state === `card_${group}`)!;
      expect(chip.label).toBe(count[0]);
      expect(chip.group).toBe("Shot");
      expect(chip.icon).toBe("camera");
      expect(chip.options[0]).toEqual({ value: "none", label: "None" });
      expect(chip.options.slice(1)).toHaveLength(count[1]);
    }
    expect(bar.chips!.filter((item) => item.state.startsWith("card_") && item.group === "Shot").length).toBe(Object.keys(expected).length);
    expect(bar.chips!.filter((item) => item.state.startsWith("card_") && item.group === "Details").map((item) => item.state)).toEqual(["card_atmosphere", "card_pace"]);
    expect(bar.chips!.length).toBeLessThanOrEqual(16); // the kit page schema's limit
  });

  test("every Video Create chip is icon-only with a registered icon, and orientation options carry icons", async () => {
    const { row } = await owner();
    const page = getAppPage(row, "video", "create");
    expect(page.ok).toBe(true);
    if (!page.ok) return;
    const bar = ((page.value as { body: Array<{ type: string; chips?: Array<{ state: string; icon?: string; icon_only?: boolean; options: Array<{ value: string; icon?: string }> }> }> }).body.flatMap((n: any) => n.type === "split_view" ? [...n.aside, ...n.main.flatMap((m: any) => m.type === "tabs" ? m.tabs[0].body : [m])] : [n]) as any[]).find((item: any) => item.type === "prompt_bar") as { chips: Array<AnyChip & { options: Array<{ value: string | number; label: string; icon?: string }> }> };
    const { iconNames } = await import("../../frontend/node_modules/@maipai/ui/src/icons");
    const registry = new Set<string>(iconNames);
    expect(bar.chips!.length).toBeLessThanOrEqual(16);
    for (const chip of bar.chips!) {
      // Advanced rows keep their names visible inside the popover, and since U5 the Frame and Style chips and Sound read as named chips ("Length 5 seconds", "Look Auto"); every other chip stays icon-only.
      const named = ["Advanced", "Frame", "Style"].includes((chip as { group?: string }).group ?? "") || chip.state === "voices";
      if (!named) expect(chip.icon_only, chip.state).toBe(true);
      if (!named || chip.icon) expect(registry.has(chip.icon ?? ""), `${chip.state} icon ${chip.icon}`).toBe(true);
      for (const option of chip.options) if (option.icon) expect(registry.has(option.icon), `${chip.state}/${option.value}`).toBe(true);
    }
    const orientation = bar.chips!.find((chip) => chip.state === "orientation")!;
    expect(orientation.options.find((o) => o.value === "landscape")!.icon).toBe("rectangle-horizontal");
    expect(orientation.options.find((o) => o.value === "portrait")!.icon).toBe("rectangle-vertical");
  });

  test("Video hint displays settings and fills generate_video prompt in shot-card order", async () => {
    const { row } = await owner();
    const framing = "mtpl-shotframingclose";
    const light = "mtpl-shotlightgolden";
    const lens = "mtpl-shotlenswide";
    const filmStock = "mtpl-shotfilmstockwarm";
    const hint = await resolveComposerHint(row, { mode: "video", settings: { card_framing: framing, card_light: light, card_lens: lens, card_film_stock: filmStock } }, ["generate_video"]);
    expect(hint?.settings).toEqual({ card_framing: framing, card_light: light, card_lens: lens, card_film_stock: filmStock });
    expect(composerHintItem(hint!).text).toContain("framing close-up, light warm late-day light, lens wide lens, film stock warm fine grain");
    const filled = fillComposerDefaults(hint!, "generate_video", { prompt: "a dog chases a ball" });
    const expected = composeShotPrompt({ subject: "a dog chases a ball", framing, light, lens, film_stock: filmStock }).prompt;
    expect(filled.prompt).toBe(expected);
    expect(String(filled.prompt).startsWith("a dog chases a ball")).toBe(true);
    expect(fillComposerDefaults(hint!, "generate_video", { prompt: expected }).prompt).toBe(expected);
  });

  test("unknown ids, other tools, and minor bands preserve existing gates", async () => {
    const { row, client } = await owner();
    const hint = (await resolveComposerHint(row, { mode: "video", settings: { card_framing: "missing-id" } }, ["generate_video"]))!;
    expect(fillComposerDefaults(hint, "generate_video", { prompt: "leave this" }).prompt).toBe("leave this");
    expect(fillComposerDefaults(hint, "another_tool", { prompt: "leave this" }).prompt).toBe("leave this");
    const { row: kid } = await child(client);
    expect(listFragments({ actor: kid as PersonRow, group: "framing" })).toHaveLength(9);
    const teen = { ...kid, role: "teen" } as PersonRow;
    expect(listFragments({ actor: teen, group: "framing" })).toHaveLength(9);
    const denied = await resolveComposerHint(kid as PersonRow, { mode: "video", settings: { card_framing: "mtpl-shotframingclose" } }, ["generate_video"]);
    expect(denied).toBeNull();
  });
});
