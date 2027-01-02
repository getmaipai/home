import { __setYouTubeMusicStationCompleterForTests } from "@/lib/media/youtubeMusic";
import { db } from "@/db";
import { eq } from "drizzle-orm";
import { mediaSources } from "@/db/schema";
import { musicHousehold, song } from "./musicSupport";

export const reset = () => __setYouTubeMusicStationCompleterForTests(null);
export const tracks = (count = 24) => Array.from({ length: count }, (_, index) => song(String.fromCharCode(97 + index), `Fixture song ${index + 1}`));
/** A model that answers each station step, with the given answers in place of the defaults. */
export function model(answers: { drop?: unknown; songs?: unknown; lines?: unknown } = {}) {
  __setYouTubeMusicStationCompleterForTests(async (_role, messages) => {
    const asked = String(messages[0]?.content ?? "");
    const value = asked.includes('"queries"') ? { queries: ["calm acoustic", "soft guitar", "morning folk"] }
      : asked.includes('"drop"') ? { drop: answers.drop ?? [] }
        : asked.includes('"songs"') ? { songs: answers.songs ?? [] }
          : asked.includes('"description"') ? { description: "Gentle songs" }
            : { lines: answers.lines ?? ["Welcome to the station"] };
    return { ok: true, value: { text: JSON.stringify(value), finish_reason: "stop", model: "fixture" } } as never;
  });
}
export async function station(search: (query: string) => unknown) {
  const asked: string[] = [];
  const household = await musicHousehold({ youtubeMusicSearch: async ({ query }: { query: string }) => { asked.push(query); return search(query); }, privacy: async () => ({ rows: [{ id: "youtube-read" }] }) } as never);
  const response = await household.owner.post("/api/plugins/audio/youtube-music/search", { aiStation: true, prompt: "gentle acoustic music for a calm morning" });
  const { id } = await response.json() as { id: string };
  const saved = () => JSON.parse(db.select().from(mediaSources).where(eq(mediaSources.id, id)).get()!.station!) as { tracks: Array<{ title: string }>; tuning: string[]; dj: string };
  return { ...household, asked, id, saved };
}
