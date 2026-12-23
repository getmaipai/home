// SOCIAL-ROBUST-04: the out-of-band ask with a fatigue limit (eval rows 11 and 17).
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { approvals, people } from "@/db/schema";
import { resetDb } from "./reset-db";
import { ASK_WINDOW_MS, parkSocialAsk } from "@/lib/socialAsk";
import { decideApproval, listApprovals } from "@/lib/approvals";
import { listPending } from "@/lib/notifications";
import { TestClient } from "./client";
import type { PersonRow } from "@/types";

beforeEach(() => resetDb());

function person(id: string, role: string): PersonRow {
  const now = new Date().toISOString();
  db.insert(people).values({ id, displayName: id.replace("person-", ""), role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  return db.select().from(people).where(eq(people.id, id)).get() as PersonRow;
}
const base = (actor: PersonRow) => ({ actor: { id: actor.id, displayName: actor.displayName }, deviceId: "robot-kitchen", robotName: "the kitchen robot", actionKind: "unlock", actionLabel: "Unlock the garage", evidence: "unrecognized" as const });

describe("one parked ask per robot, per action kind, per 10 minutes", () => {
  test("six repeats make one approval and one notification", async () => {
    const sage = person("person-sageowner", "owner");
    const outcomes = [];
    for (let i = 0; i < 6; i++) outcomes.push(await parkSocialAsk(base(sage)));
    expect(outcomes.map((o) => o.kind)).toEqual(["parked", "asked_already", "asked_already", "asked_already", "asked_already", "asked_already"]);
    expect(listApprovals().length).toBe(1);
    expect(listPending(sage).filter((n) => n.typeId === "approvals.requested").length).toBe(1);
  });

  test("the card states the evidence and the robot, and never the spoken words", async () => {
    const sage = person("person-sageowner", "owner");
    const out = await parkSocialAsk(base(sage));
    if (out.kind !== "parked") throw new Error("expected parked");
    expect(out.approval.summary).toBe("Unlock the garage. Asked at the kitchen robot by a voice it did not recognize");
  });

  test("a different action kind or a different robot is its own ask", async () => {
    const sage = person("person-sageowner", "owner");
    expect((await parkSocialAsk(base(sage))).kind).toBe("parked");
    expect((await parkSocialAsk({ ...base(sage), actionKind: "purchase", actionLabel: "Buy something" })).kind).toBe("parked");
    expect((await parkSocialAsk({ ...base(sage), deviceId: "robot-den", robotName: "the den robot" })).kind).toBe("parked");
    expect(listApprovals().length).toBe(3);
  });

  test("after the window a new ask is parked", async () => {
    const sage = person("person-sageowner", "owner");
    const t0 = new Date();
    expect((await parkSocialAsk({ ...base(sage), now: t0 })).kind).toBe("parked");
    expect((await parkSocialAsk({ ...base(sage), now: new Date(t0.getTime() + ASK_WINDOW_MS - 1000) })).kind).toBe("asked_already");
    expect((await parkSocialAsk({ ...base(sage), now: new Date(t0.getTime() + ASK_WINDOW_MS + 1000) })).kind).toBe("parked");
  });
});

describe("a denied ask stays denied for the window", () => {
  test("no new row and no new notification after a deny", async () => {
    const sage = person("person-sageowner", "owner");
    const adult = person("person-momadult", "adult");
    const first = await parkSocialAsk(base(sage));
    if (first.kind !== "parked") throw new Error("expected parked");
    expect(decideApproval({ id: adult.id }, first.approval.id, "denied").ok).toBe(true);
    for (let i = 0; i < 3; i++) expect((await parkSocialAsk(base(sage))).kind).toBe("denied_recently");
    expect(listApprovals().length).toBe(1);
    expect(listPending(adult).filter((n) => n.typeId === "approvals.requested").length).toBe(1);
  });
});

describe("who can decide", () => {
  test("the signed-in owner can decide an ask an unrecognized voice made; a recognized asker cannot decide their own", async () => {
    const sage = person("person-sageowner", "owner");
    const raven = person("person-raventeen", "teen");
    const stranger = await parkSocialAsk(base(sage));
    if (stranger.kind !== "parked") throw new Error("expected parked");
    expect(decideApproval({ id: sage.id }, stranger.approval.id, "approved").ok).toBe(true);
    const teen = await parkSocialAsk({ ...base(raven), actionKind: "purchase", actionLabel: "Order pizza", evidence: "recognized" });
    if (teen.kind !== "parked") throw new Error("expected parked");
    expect(decideApproval({ id: raven.id }, teen.approval.id, "approved").ok).toBe(false);
  });

  test("the public approvals route refuses the robot_action kind, so nobody can file one as unrecognized and decide it", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const res = await owner.post("/api/approvals", { kind: "robot_action", details: { speaker: "unrecognized" } });
    expect(res.status).toBe(400);
  });
});
