import { afterEach, beforeEach, expect, test } from "bun:test";
import { db } from "@/db";
import { attachments, pictureJobs } from "@/db/schema";
import { PageNodeSchema } from "@/kit/schema/types";
import { appRouteAllowed, getAppPage } from "@/lib/apps";
import { imageAppData } from "@/lib/imageApp";
import { setFavoriteFile } from "@/lib/videos/favorites";
import { __resetPackageCachesForTests } from "@/lib/plugins";
import { owner } from "./support/testAuth";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());
afterEach(() => __resetPackageCachesForTests());

const picture = (id: string, personId: string) => db.insert(attachments).values({ id, ownerPersonId: personId, mediaType: "image/jpeg", size: 1, sha256: id, storagePath: `x/${id}`, provenance: 'picture-gen:{"audience":"all-ages"}', createdAt: new Date().toISOString(), hlc: "h" } as never).run();

type Node = Record<string, unknown>;
function find(value: unknown, pick: (node: Node) => boolean): Node | undefined {
  if (Array.isArray(value)) { for (const item of value) { const hit = find(item, pick); if (hit) return hit; } return undefined; }
  if (!value || typeof value !== "object") return undefined;
  const node = value as Node;
  if (pick(node)) return node;
  for (const child of Object.values(node)) { const hit = find(child, pick); if (hit) return hit; }
  return undefined;
}

test("Image Create shows what was made as a result feed with Stop, Try again, Favorite and Delete wired to image actions", async () => {
  const { row } = await owner();
  const page = getAppPage(row, "image", "create");
  expect(page.ok).toBe(true);
  if (!page.ok) return;
  // The kit refuses an invalid page on the client ("Could not open this app"); the served page must pass its own schema.
  expect(PageNodeSchema.safeParse(page.value).success).toBe(true);
  const feed = find(page.value, (node) => node.type === "result_feed") as { bind: { path: string }; handlers: Record<string, { call?: { target: string } }>; actions?: Array<{ label: string }> } | undefined;
  expect(feed).toBeTruthy();
  expect(feed!.bind.path).toBe("feed");
  const targets = JSON.stringify(feed!.handlers);
  for (const word of ["/api/plugins/image/actions/cancel", "/api/plugins/image/actions/retry", "/api/plugins/image/actions/favorite"]) expect(targets).toContain(word);
  expect(JSON.stringify(feed!.actions ?? [])).toContain("/api/plugins/image/actions/delete");
  for (const action of ["cancel", "retry", "delete", "favorite"]) expect(appRouteAllowed(row, "image", "actions", action), action).toBe(true);
});

test("the feed rows carry words, status, picture address and the heart", async () => {
  const { row } = await owner();
  picture("img-feed-a", row.id);
  setFavoriteFile(row, "img-feed-a", true);
  const rows = imageAppData(row, "feed", {}) as Array<Record<string, unknown>>;
  const mine = rows.find((item) => item.id === "img-feed-a");
  expect(mine).toBeTruthy();
  expect(mine!.status).toBe("ready");
  expect(mine!.favorite).toBe(true);
  // A picture is a still, never a clip: the kit plays `src` as a video, so the full picture goes in `poster` and `src` stays empty.
  expect(mine!.src).toBe("");
  expect(String(mine!.poster)).toContain("/api/files/");
  expect(typeof mine!.words).toBe("string");
});

test("polling a finished picture job settles the missing job row", async () => {
  const { row } = await owner();
  const result = imageAppData(row, "feed", { id: "picture-job:finished" }) as Array<Record<string, unknown>>;
  expect(result).toHaveLength(1);
  expect(result[0]).toMatchObject({ id: "picture-job:finished", status: "ready" });
});

test("polling a missing file id returns no rows", async () => {
  const { row } = await owner();
  expect(imageAppData(row, "feed", { id: "missing-file" })).toEqual([]);
});

test("polling an existing job tile returns its own row", async () => {
  const { row } = await owner();
  const now = new Date().toISOString();
  db.insert(pictureJobs).values({ id: "still-running", personId: row.id, kind: "generate", state: "running", prompt: "a fox", request: JSON.stringify({ size: "square", n: 1 }), files: "[]", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  const result = imageAppData(row, "feed", { id: "picture-job:still-running" }) as Array<Record<string, unknown>>;
  expect(result).toHaveLength(1);
  expect(result[0]?.id).toBe("picture-job:still-running");
  expect(result[0]?.status).toBe("generating");
});
