import { jsonBody } from "@/lib/validation";
import { apiRouter, respond } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { addPictureToCollection, createImageCollection, deleteImageCollection, removePictureFromCollection, renameImageCollection, reorderImageCollection } from "@/lib/images/collections";

export function imageCollectionRoutes() {
  const routes = apiRouter();
  routes.post("/collections/new", requireAuth, async (c) => respond(c, createImageCollection(c.get("person"), (await jsonBody(c)).title)));
  routes.post("/collections/add", requireAuth, async (c) => respond(c, addPictureToCollection(c.get("person"), await jsonBody(c))));
  routes.post("/collections/remove", requireAuth, async (c) => respond(c, removePictureFromCollection(c.get("person"), await jsonBody(c))));
  routes.post("/collections/reorder", requireAuth, async (c) => respond(c, reorderImageCollection(c.get("person"), await jsonBody(c))));
  routes.post("/collections/rename", requireAuth, async (c) => respond(c, renameImageCollection(c.get("person"), await jsonBody(c))));
  routes.post("/collections/delete", requireAuth, async (c) => respond(c, deleteImageCollection(c.get("person"), await jsonBody(c))));
  return routes;
}
