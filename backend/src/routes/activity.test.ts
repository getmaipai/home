import { approvalInboxOrder } from "@/lib/approvalInboxOrder";

test("activity approval inbox orders live cards for this actor and drops expired or other-person cards", () => {
  const result = approvalInboxOrder([
    { id: "later", actorId: "sage", expiresAt: "2026-12-22T00:00:00Z" },
    { id: "other", actorId: "alex", expiresAt: "2026-12-20T00:00:00Z" },
    { id: "expired", actorId: "sage", expiresAt: "2026-12-20T00:00:00Z" },
    { id: "soon", actorId: "sage", expiresAt: "2026-12-21T01:00:00Z" },
  ], "sage", Date.parse("2026-12-21T00:00:00Z"));
  expect(result.map((row) => row.id)).toEqual(["soon", "later"]);
});
import { expect, test } from "bun:test";
