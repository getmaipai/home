// A household with one searched song whose relay session is faked. No test contacts Google or YouTube.
import { afterAll } from "bun:test";
import { __setYouTubeFetchForTests } from "@/routes/youtube";
import { API, musicHousehold, song } from "./musicSupport";

export const A = "a".repeat(11);
export const B = "b".repeat(11);

export async function searched() {
  let sessions = 0;
  const house = await musicHousehold({ youtubeMusicSearch: async () => ({ items: [song("a", "Garden Song", { album: "Fixture Album" }), song("b", "Second Song")] }) });
  __setYouTubeFetchForTests((async (input) => {
    if (String(input).includes("/stack/v1/youtube/sessions")) sessions++;
    return Response.json({ session: `fixture-${sessions}`, expires_at: new Date(Date.now() + 600_000).toISOString(), tracks: [{ id: "audio-fixture", kind: "audio", mime: "audio/mp4", codecs: "aac", bytes: 1 }] });
  }) as typeof fetch);
  await house.owner.post(`${API}/search`, { query: "garden" });
  return { ...house, sessions: () => sessions };
}
