import { z } from "zod";
import { heardSongFor } from "@/lib/music/heardSong";
import { houseLanFetch } from "@/lib/house/connection";

/** One Home Assistant entity as the states API reports it. */
export type PlayerState = { entity_id: string; state: string; attributes: Record<string, unknown> };

export type WhatIsPlaying = { title: string; artist?: string; series?: string; player?: string; from: "home" | "home_assistant" };
export type WhatIsPlayingDeps = { readPlayers(): Promise<PlayerState[]> };

/** Titles come from a device screen or an integration, so they are cut before they reach a prompt or a card. */
const TITLE_MAX = 200;

const clean = (value: unknown): string => {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim().slice(0, TITLE_MAX).trim();
};

/** Only a live "now playing" counts: a cleared one stays in memory until its window runs out, but it is no longer what plays. */
function homeAnswer(deviceId: string): WhatIsPlaying | null {
  const song = heardSongFor(deviceId);
  if (!song || !song.nowPlaying) return null;
  const title = clean(song.title);
  if (!title) return null;
  const artist = clean(song.artist);
  return { ...(artist ? { artist } : {}), from: "home", title } as WhatIsPlaying;
}

function assistantAnswer(players: PlayerState[]): WhatIsPlaying | null {
  const playing = players
    .filter((player) => player.state === "playing")
    .map((player) => ({ player, title: clean(player.attributes.media_title) }))
    .filter((entry) => entry.title !== "");
  if (playing.length === 0) return null;
  // Two players on different titles means nobody knows what this robot hears, so say nothing rather than guess.
  if (new Set(playing.map((entry) => entry.title)).size > 1) return null;
  const { player, title } = playing[0]!;
  const series = clean(player.attributes.media_series_title ?? player.attributes.series_title);
  const name = clean(player.attributes.friendly_name ?? player.attributes.app_name);
  const artist = clean(player.attributes.media_artist ?? player.attributes.media_album_artist);
  return {
    ...(artist ? { artist } : {}),
    ...(series ? { series } : {}),
    ...(name ? { player: name } : {}),
    from: "home_assistant",
    title,
  };
}

/** Reads the media_player entities over the household's own Home Assistant connection, the same way act.ts reads one entity. */
const PLAYERS_TEMPLATE = "{% set ns = namespace(r=[]) %}{% for s in states | selectattr('domain','eq','media_player') %}{% set ns.r = ns.r + [{'entity_id': s.entity_id, 'state': s.state, 'attributes': {'media_title': s.attributes.get('media_title'), 'media_artist': s.attributes.get('media_artist'), 'media_album_artist': s.attributes.get('media_album_artist'), 'media_series_title': s.attributes.get('media_series_title'), 'app_name': s.attributes.get('app_name'), 'friendly_name': s.name}}] %}{% endfor %}{{ ns.r | tojson }}";

const PlayerListSchema = z.array(z.object({ entity_id: z.string(), state: z.string(), attributes: z.record(z.string(), z.unknown()) }));

const defaultDeps: WhatIsPlayingDeps = {
  async readPlayers(): Promise<PlayerState[]> {
    try {
      const connection = houseLanFetch();
      if (!connection.ok) return [];
      const response = await connection.lanFetch("/api/template", { method: "POST", headers: { Authorization: `Bearer ${connection.token}`, "Content-Type": "application/json" }, body: JSON.stringify({ template: PLAYERS_TEMPLATE }) });
      if (!response.ok || response.truncated || response.status < 200 || response.status >= 300) return [];
      const parsed = PlayerListSchema.safeParse(JSON.parse(response.text));
      return parsed.success ? parsed.data : [];
    } catch {
      return [];
    }
  },
};

/** What is playing right now, for the investigate loop: Home's own player first, then the house's media players. Never guesses. */
export async function whatIsPlaying(deviceId: string, deps: WhatIsPlayingDeps = defaultDeps): Promise<WhatIsPlaying | null> {
  const home = homeAnswer(deviceId);
  if (home) return home;
  let players: PlayerState[];
  try {
    players = await deps.readPlayers();
  } catch {
    return null;
  }
  return assistantAnswer(Array.isArray(players) ? players : []);
}