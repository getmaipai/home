// The busy-room switch (docs/design/voice-separation-2027-01-01.md, "When it runs"): one strong sign or two weaker
// signs switch voice separation on for a bot; it stays on a few minutes, a real second voice keeps it on longer and an
// empty second stream switches it off sooner. Per bot, memory only: room readings are never logged or written.
import { BUSY_ROOM } from "./busyRoomThresholds";

export type RoomSigns = { talkShare: number | null; talkThroughWake: boolean | null; directions: number | null; screenSound: boolean; backgroundDbfs: number | null };
export type BusyReason = "talk_share" | "screen" | "two_signs" | "quiet";
export type BusyRoom = {
  note(signs: RoomSigns, nowMs: number): void;
  afterTurn(result: { secondVoice: boolean }, nowMs: number): void;
  state(nowMs: number): { on: boolean; reason: BusyReason };
};

function reasonFor(signs: RoomSigns): BusyReason {
  if (signs.talkShare !== null && signs.talkShare > BUSY_ROOM.TALK_SHARE_STRONG) return "talk_share";
  if (signs.screenSound) return "screen";
  const weaker = [
    signs.talkShare !== null && signs.talkShare >= BUSY_ROOM.TALK_SHARE_WEAK,
    signs.talkThroughWake === true,
    signs.directions !== null && signs.directions >= 2,
    signs.backgroundDbfs !== null && signs.backgroundDbfs >= BUSY_ROOM.BACKGROUND_WEAK_DBFS,
  ].filter(Boolean).length;
  return weaker >= 2 ? "two_signs" : "quiet";
}

function makeBusyRoom(): BusyRoom {
  let offAt = 0;
  let reason: BusyReason = "quiet";
  const on = (nowMs: number) => nowMs < offAt;
  return {
    note(signs, nowMs) {
      const found = reasonFor(signs);
      if (found === "quiet") return;
      reason = found;
      offAt = nowMs + BUSY_ROOM.STAY_ON_MS;
    },
    afterTurn(result, nowMs) {
      if (!on(nowMs)) return;
      offAt = result.secondVoice ? nowMs + BUSY_ROOM.STAY_ON_MS : Math.min(offAt, nowMs + BUSY_ROOM.EMPTY_STREAM_STAY_MS);
    },
    state: (nowMs) => (on(nowMs) ? { on: true, reason } : { on: false, reason: "quiet" }),
  };
}

const rooms = new Map<string, BusyRoom>();

export function busyRoomFor(deviceId: string): BusyRoom {
  let room = rooms.get(deviceId);
  if (!room) {
    if (rooms.size >= BUSY_ROOM.MAX_BOTS) rooms.delete(rooms.keys().next().value as string);
    room = makeBusyRoom();
    rooms.set(deviceId, room);
  }
  return room;
}

export function __resetBusyRoomsForTests(): void { rooms.clear(); }
