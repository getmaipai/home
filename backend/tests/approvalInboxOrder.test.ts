import { expect, test } from "bun:test";
import { approvalInboxOrder } from "@/lib/approvalInboxOrder";

const now = Date.parse("2026-12-21T12:00:00Z");

test("only this person's live cards, the soonest to expire first", () => {
  const cards = [
    { id: "a", actorId: "p1", expiresAt: "2026-12-21T13:00:00Z" },
    { id: "b", actorId: "p1" },
    { id: "c", actorId: "p1", expiresAt: "2026-12-21T12:30:00Z" },
    { id: "d", actorId: "p2", expiresAt: "2026-12-21T12:10:00Z" },
    { id: "e", actorId: "p1", expiresAt: "2026-12-21T11:00:00Z" },
    { id: "f", expiresAt: "2026-12-21T12:10:00Z" },
  ];
  expect(approvalInboxOrder(cards, "p1", now).map((c) => c.id)).toEqual(["c", "a", "b"]);
});
