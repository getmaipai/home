import { requireAuth } from "@/middleware/auth";
import { apiRouter, refuseWith } from "@/lib/openapi";
import { acceptReview, discardReview, listReview } from "@/lib/memoryReview";

// MEM-03: the risky facts waiting for their person. Own list by default; a
// child's list only for an owner or admin (the existing child memory rule),
// never a teen's or another adult's. The lib answers 404 for a list or item
// the actor may not see, so existence is not disclosed.
export const memoryReviewRoutes = apiRouter();

memoryReviewRoutes.get("/", requireAuth, (c) => {
  const actor = c.get("person");
  const result = listReview(actor, c.req.query("person") || actor.id);
  if (!result.ok) return refuseWith(c, result);
  return c.json({ items: result.value, total: result.value.length });
});

memoryReviewRoutes.post("/:id/accept", requireAuth, (c) => {
  const result = acceptReview(c.get("person"), c.req.param("id"));
  if (!result.ok) return refuseWith(c, result);
  return c.json(result.value);
});

memoryReviewRoutes.post("/:id/discard", requireAuth, (c) => {
  const result = discardReview(c.get("person"), c.req.param("id"));
  if (!result.ok) return refuseWith(c, result);
  return c.json({ discarded: true });
});
