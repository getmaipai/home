// HANDOFF-01d: this browser as one of the person's screens. It registers on the first thing it plays, says what is playing every
// few seconds, and (in one tab only) listens for something sent to it from another screen. The id is not a credential: every call
// also needs the person's own session.
import { useEffect, useRef } from "react";
import { request } from "@/lib/api";

export const PRESENCE_EVERY_MS = 4_000;
const storageKey = (personId: string) => `maipai-screen:${personId}`;

export const screenId = (personId: string): string | null => localStorage.getItem(storageKey(personId));
export const screenHeaders = (personId: string): Record<string, string> => {
  const id = screenId(personId);
  return id ? { "x-maipai-screen": id } : {};
};

async function ensureScreen(personId: string): Promise<string> {
  const known = screenId(personId);
  const made = await request<{ id: string }>("/api/devices/me/screen", { method: "POST", body: JSON.stringify(known ? { device_id: known } : {}) });
  localStorage.setItem(storageKey(personId), made.id);
  return made.id;
}

/** What another screen can be asked to play: a library item, or the YouTube video this player is showing. */
export function castIdOf(item: Record<string, unknown>): string | null {
  const id = String(item.id ?? "");
  if (id.startsWith("media-")) return id;
  return String(item.src ?? "").startsWith("/api/youtube/video/") && /^[A-Za-z0-9_-]{11}$/.test(id) ? `youtube:${id}` : null;
}
export const youtubeWatchRoute = (videoId: string, position: number) => `/apps/video/youtube-watch?id=${videoId}&t=${Math.floor(position)}`;

export interface Playing { id: string; position_s: number; playing: boolean }
type PlayCommand = { type: "device-command"; id: string; kind: string; payload: { media_id: string; position_s: number } };

export function playCommandOf(data: string): PlayCommand | null {
  try {
    const value = JSON.parse(data) as PlayCommand;
    return value?.type === "device-command" && value.kind === "play_media" && typeof value.payload?.media_id === "string" ? value : null;
  } catch {
    return null;
  }
}

/** One socket for one screen, reopened while it stays wanted. Returns the way to close it for good. */
export function openChannel(id: string, onPlay: (mediaId: string, position: number) => Promise<void>, connect: (url: string) => WebSocket = (url) => new WebSocket(url)): () => void {
  let socket: WebSocket | null = null;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let closed = false;
  const open = () => {
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    socket = connect(`${proto}//${window.location.host}/api/devices/me/events?screen=${encodeURIComponent(id)}`);
    socket.onmessage = (event) => {
      const command = playCommandOf(String(event.data));
      if (!command) return;
      // Acked either way: a screen that cannot play it must not be asked again after the person has moved on.
      void onPlay(command.payload.media_id, command.payload.position_s).catch(() => undefined).finally(() => socket?.send(JSON.stringify({ type: "ack", id: command.id })));
    };
    socket.onclose = () => { if (!closed) retry = setTimeout(open, 10_000); };
  };
  open();
  return () => { closed = true; if (retry) clearTimeout(retry); socket?.close(); };
}

export function useScreenHandoff(personId: string | undefined, current: () => Playing | null, onPlay: (mediaId: string, position: number) => Promise<void>): void {
  const currentRef = useRef(current); currentRef.current = current;
  const playRef = useRef(onPlay); playRef.current = onPlay;
  useEffect(() => {
    if (!personId) return;
    let stop: (() => void) | null = null;
    let release: (() => void) | null = null;
    let live = true;
    let reported = false;
    let registering = false;
    // The one tab that holds the lock holds the socket; a second connection for one device would replace the first.
    const listen = (id: string) => {
      if (stop || release || !live) return;
      const hold = () => new Promise<void>((resolve) => {
        if (!live) return resolve();
        stop = openChannel(id, (mediaId, position) => playRef.current(mediaId, position));
        release = resolve;
      });
      if (navigator.locks) void navigator.locks.request("maipai-device-channel", hold);
      else void hold();
    };
    const tick = async () => {
      const now = currentRef.current();
      try {
        if (now) {
          if (!screenId(personId)) {
            if (registering) return;
            registering = true;
            listen(await ensureScreen(personId).finally(() => { registering = false; }));
          }
          await request("/api/devices/me/media", { method: "PUT", headers: screenHeaders(personId), body: JSON.stringify({ media: { media_id: now.id, position_s: now.position_s, playing: now.playing } }) });
          reported = true;
        } else if (reported) {
          reported = false;
          await request("/api/devices/me/media", { method: "PUT", headers: screenHeaders(personId), body: JSON.stringify({ media: null }) });
        }
      } catch {
        // A guest, a signed-out tab or a removed screen: forget the id so the next play registers again.
        if (now) localStorage.removeItem(storageKey(personId));
      }
    };
    const known = screenId(personId);
    if (known) listen(known);
    const timer = setInterval(() => void tick(), PRESENCE_EVERY_MS);
    return () => { live = false; clearInterval(timer); release?.(); stop?.(); };
  }, [personId]);
}
