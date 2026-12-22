import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { createHouseholdCompanion, setHouseholdCompanionStatus } from "@/lib/householdCompanions";
import { companionsForControls } from "@/lib/robotCompanion";

const companionsRoot = join(process.env.MAIPAI_DATA_DIR!, "companions");
const author = { display_name: "Jesse" };
beforeEach(() => rmSync(companionsRoot, { recursive: true, force: true }));
afterEach(() => rmSync(companionsRoot, { recursive: true, force: true }));

function household(name: string, audience: "adult" | "teen" | "all", ready: boolean): string {
  const made = createHouseholdCompanion({ display_name: name } as never, author, audience);
  if (!made.ok) throw new Error("fixture failed");
  if (ready) setHouseholdCompanionStatus(made.value.id, "ready");
  return made.value.id;
}

describe("robot companion choices include household companions", () => {
  test("a ready adult household companion appears for adult controls and is hidden at child controls", () => {
    const id = household("Bmo", "adult", true);
    expect(companionsForControls("adult").map((p) => p.id)).toContain(id);
    expect(companionsForControls("child").map((p) => p.id)).not.toContain(id);
  });
  test("a ready all-ages household companion appears at child controls", () => {
    const id = household("Kermy", "all", true);
    expect(companionsForControls("child").map((p) => p.id)).toContain(id);
  });
  test("a draft household companion never appears", () => {
    const id = household("Drafty", "adult", false);
    expect(companionsForControls("adult").map((p) => p.id)).not.toContain(id);
  });
});
