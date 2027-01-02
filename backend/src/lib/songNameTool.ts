import { isDeviceConnected } from "@/lib/deviceCommands";
import { getDeviceState } from "@/lib/deviceStates";
import { requestListen, type ListenOutcome } from "@/lib/music/listenRequests";
import { confirmHeardSong, findHeardCandidate, heardSongFor, rejectHeardSong } from "@/lib/music/heardSong";
import { issueDeviceCommand } from "@/lib/deviceCommands";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { devices, people } from "@/db/schema";
import { speakerAgeBand } from "@/lib/ageBand";
import { whatIsPlaying } from "@/lib/perception/whatIsPlaying";

export const SONG_NAME_TOOL_ID = "song_name";
export type SongNameArgs = { action?: "listen" | "playback" | "reject" | "suggest" | "confirm"; title?: string; question?: string };

/** What the robot shows: the same `Title - Artist` form the body sets when it names a song itself. */
export function shownTitle(song: { title: string; artist?: string | null }): string { return song.artist ? `${song.title} - ${song.artist}` : song.title; }

export function sendSongTitle(deviceId: string, text: string): void {
  try { issueDeviceCommand(deviceId, "song_title" as never, { text: text.slice(0, 80) }, 60_000); } catch { /* command delivery never fails the answer */ }
}

export function songNameText(outcome: ListenOutcome): string {
  if (outcome.status === "matched") {
    const song = outcome.result;
    const details = [song.album || undefined, undefined].filter(Boolean).join(", ");
    return `That is ${song.title} by ${song.artist}${details ? ` (${details})` : ""}.`;
  }
  if (outcome.status === "no_match") return "I listened but could not tell which song that is.";
  if (outcome.status === "needs_confirm") return "I may have a match; the household has song naming set to ask first.";
  if (outcome.status === "not_ready") return outcome.line;
  if (outcome.status === "timeout") return "The robot did not answer in time.";
  if (outcome.status === "rate_limited") return "I could not listen again yet.";
  return "I could not identify the song just now.";
}

/** Titles from the house's own screens carry no rating, so only an adult's robot is told them (rule I6). Home's own player is handled before this. */
async function houseTitle(deviceId: string): Promise<string | null> {
  const device = db.select({ personId: devices.personId }).from(devices).where(eq(devices.id, deviceId)).get();
  const person = device ? db.select().from(people).where(eq(people.id, device.personId)).get() : undefined;
  if (!person || speakerAgeBand(person, new Date()) !== "adult") return null;
  const playing = await whatIsPlaying(deviceId);
  if (!playing) return null;
  const by = playing.artist ? ` by ${playing.artist}` : "";
  const from = playing.series ? `, from ${playing.series}` : "";
  const on = playing.player ? `, on ${playing.player}` : "";
  return `That is ${playing.title}${by}${from}${on}.`;
}

export async function runSongNameTool(input: { callId: string; deviceId?: string | null; surface: string; args?: SongNameArgs; command?: (deviceId: string, text: string) => void; /** Told when the answer names a title from a screen or heard in the room. */ onScreenTitle?: () => void }) {
  let text = "I can only listen through the robot right now.";
  try {
    if (input.surface === "robot" && input.deviceId) {
      const action = input.args?.action ?? "listen";
      const titleCommand = (text: string) => { try { (input.command ?? sendSongTitle)(input.deviceId!, text); } catch { /* command delivery never fails the answer */ } };
      if (action === "playback") text = "I can name the song, but I cannot control the player from here. Use the player on your screen.";
      else if (action !== "listen") {
        const current = heardSongFor(input.deviceId);
        if (!current) text = "I do not have a recent song guess to discuss.";
        else if (action === "reject") {
          const next = rejectHeardSong(input.deviceId);
          if (current.source === "home") text = "That is the song Home is playing, so I know its name.";
          else if (next) { text = `Then it may be ${next.title}${next.artist ? ` by ${next.artist}` : ""} (heard by ${next.source === "library" ? "your library" : next.source === "shazam" ? "Shazam" : "AcoustID"}). Does that sound right?`; titleCommand(shownTitle(next)); }
          else { text = "I have no other guess. I can listen again."; titleCommand(""); }
        } else if (action === "suggest") {
          const found = findHeardCandidate(input.deviceId, input.args?.title ?? "");
          text = found ? `Yes, ${found.candidate.source === "library" ? "your library" : found.candidate.source === "shazam" ? "Shazam" : found.candidate.source === "home" ? "Home" : "AcoustID"} also suggested that.` : `No service suggested that; I only heard ${current.title}${current.artist ? ` by ${current.artist}` : ""}.`;
        } else {
          const confirmed = confirmHeardSong(input.deviceId, input.args?.title);
          text = confirmed ? `Got it, that is ${confirmed.title}${confirmed.artist ? ` by ${confirmed.artist}` : ""}.` : "I do not have a recent song guess to confirm.";
          if (confirmed && confirmed.title !== current.title) titleCommand(shownTitle(confirmed));
        }
      } else if (typeof input.args?.question !== "string" || input.args.question.trim().length === 0) text = "Ask me what the song is and I will listen.";
      else {
        const heard = heardSongFor(input.deviceId);
        if (heard?.source === "home" && heard.nowPlaying) {
          text = `That is ${heard.title}${heard.artist ? ` by ${heard.artist}` : ""}.`;
        } else {
          const named = await houseTitle(input.deviceId);
          if (named) { text = named; input.onScreenTitle?.(); }
          else {
            const state = getDeviceState(input.deviceId);
            if (isDeviceConnected(input.deviceId) && state && state.reachable && !state.muted) { const outcome = await requestListen(input.deviceId); text = songNameText(outcome); if (outcome.status === "matched") input.onScreenTitle?.(); }
            else text = "The robot is not ready to listen right now.";
          }
        }
      }
    }
  } catch { text = "I could not identify the song just now."; }
  return { callId: input.callId, packageId: SONG_NAME_TOOL_ID, status: "succeeded" as const, via: "tool_call" as const, args: {}, result: { reply: { text }, actions: [] }, durationMs: 0 };
}
