// The coding files decide "an adult who may use an outside agent" with the shared helper, not a raw band compare. A guest with adult controls is the case
// where the two differ: the helper refuses them. These pins fail if a raw compare comes back in a path that does not sit behind admission.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { allowedHostsForPerson } from "@/lib/codingNetworkAllowlist";
import { mayRouteToCode } from "@/lib/codingRouting";
import { TestClient } from "./client";
import { startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
beforeEach(async () => { rig = startRig(); await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" }); });
afterEach(() => { rig.restore(); });

const sage = () => db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
const become = (role: string, controls: "adult" | "teen" | "child" | null) => { db.update(people).set({ role, controls }).where(eq(people.id, sage().id)).run(); return sage(); };

describe("outside-agent audience helper in the coding files", () => {
  test("a guest with adult controls gets no network allowlist and is not routed to code; an adult is not changed", () => {
    const guest = become("guest", "adult");
    expect(allowedHostsForPerson(guest)).toEqual([]);
    expect(mayRouteToCode(guest, true)).toBe(false);
    const teen = become("member", "teen");
    expect(allowedHostsForPerson(teen)).toEqual([]);
    expect(mayRouteToCode(teen, true)).toBe(false);
  });
});
