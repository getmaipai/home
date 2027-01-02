// A video card's "Play next" and "Add to queue": a saved or made video by its id, a YouTube card by its video id.
// Only what the person may watch is queued; it is judged again when the queue is played.
import type { PersonRow } from "@/types";
import { itemsInOrder, madeFileFor } from "./appHost";
import { queueUpNext } from "./upNextQueue";
import { filterWebVideos } from "./webWatch";
import { knownWebVideo } from "./youtubeBrowse";
import { webVideoLookup } from "./youtubeLookup";

export function queueVideo(person: PersonRow, id: string, op: unknown): boolean {
  const own = itemsInOrder(person, "video", [id], 1).length > 0 || !!madeFileFor(person, "video", id);
  const video = own ? null : webVideoLookup(id) ?? knownWebVideo(id);
  if (!own && !(video && filterWebVideos({ person }, [video]).length)) return false;
  queueUpNext("video", person.id, own ? id : `yt:${id}`, op === "play_next" ? "next" : "end");
  return true;
}
