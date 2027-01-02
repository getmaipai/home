// Shared setup for the YouTube Music row tests. The Stack is faked with hand-written rows; nothing contacts Google or YouTube.
import { __setStackClientForTests } from "@/lib/stackEngine";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __setYouTubeMusicStationCompleterForTests, forgetYouTubeMusicForTests } from "@/lib/media/youtubeMusic";
import { __resetYouTubeRelayForTests } from "@/routes/youtube";
import { __forgetYouTubeBrowseForTests } from "@/lib/media/youtubeBrowse";
import { resetDb } from "../../reset-db";
import { TestClient } from "../../client";

export const song = (letter: string, title: string, extra: Record<string, unknown> = {}) => ({ id: letter.repeat(11), title, artist: "Fixture Artist", explicit: false, ...extra });
export const API = "/api/plugins/audio/youtube-music";

export async function musicHousehold(stack: Record<string, unknown>) {
  resetDb(); forgetYouTubeMusicForTests(); __forgetYouTubeBrowseForTests(); __resetYouTubeRelayForTests();
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const { id } = await (await owner.post("/api/people", { displayName: "Pippa", role: "child", secret: "0000" })).json() as { id: string };
  const child = new TestClient();
  await child.post("/api/auth/verify-secret", { personId: id, secret: "0000" });
  setHouseholdSettingValue("youtube.enabled", true);
  __setStackClientForTests(stack as never);
  return { owner, child };
}
export const items = async (response: Response) => ((await response.json()) as { items: Array<{ id: string; media_url?: string }> }).items;

export function stationModel() {
  const prompts: string[] = [];
  __setYouTubeMusicStationCompleterForTests(async (_role, messages) => {
    const prompt = String(messages[0]?.content ?? ""); prompts.push(prompt);
    const text = prompt.includes('"queries"') ? JSON.stringify({ queries: ["calm acoustic", "soft guitar", "morning folk"] })
      : prompt.includes('"drop"') ? JSON.stringify({ drop: [] })
        : prompt.includes('"songs"') ? JSON.stringify({ songs: [] })
          : prompt.includes('"description"') ? JSON.stringify({ description: "Gentle songs for the morning" })
            : JSON.stringify({ lines: ["Welcome to Quiet Morning", "Settle in and enjoy the songs"] });
    return { ok: true, value: { text, finish_reason: "stop", model: "fixture" } } as never;
  });
  return prompts;
}
