/** Seek-bar previews: the Stack's storyboard levels turned into a thumbnail track whose pictures Home serves itself. */
export interface StoryboardLevel { width: number; height: number; count: number; columns: number; rows: number; interval_ms: number }
export interface Storyboard { id: string; levels: StoryboardLevel[] }

const positive = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value > 0;

export function storyboardOf(data: Record<string, unknown>): Storyboard | null {
  if (typeof data.id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(data.id) || !Array.isArray(data.levels)) return null;
  const levels = data.levels as StoryboardLevel[];
  const whole = levels.every((l) => l && positive(l.width) && positive(l.height) && positive(l.count) && positive(l.columns) && positive(l.rows) && positive(l.interval_ms));
  return whole && levels.length ? { id: data.id, levels } : null;
}

/** The sharpest level that is still a thumbnail, by its index in the Stack's list. */
export function thumbnailLevel(levels: StoryboardLevel[]): number {
  const small = levels.map((l, index) => ({ width: l.width, index })).filter((l) => l.width <= 200);
  return (small.length ? small.sort((a, b) => b.width - a.width)[0]! : { index: 0 }).index;
}

const clock = (ms: number) => new Date(ms).toISOString().slice(11, 23);
const MAX_CUES = 5_000;

export function storyboardVtt(level: StoryboardLevel, sheetAddress: (sheet: number) => string): string {
  const perSheet = level.columns * level.rows;
  const sheets = new Map<number, string>();
  const cues = Array.from({ length: Math.min(level.count, MAX_CUES) }, (_, i) => {
    const sheet = Math.floor(i / perSheet), at = i % perSheet;
    if (!sheets.has(sheet)) sheets.set(sheet, sheetAddress(sheet));
    const x = (at % level.columns) * level.width, y = Math.floor(at / level.columns) * level.height;
    return `${clock(i * level.interval_ms)} --> ${clock((i + 1) * level.interval_ms)}\n${sheets.get(sheet)}#xywh=${x},${y},${level.width},${level.height}`;
  });
  return `WEBVTT\n\n${cues.join("\n\n")}\n`;
}

/** The person's choice of playback speed on one channel. */
export const channelSpeedKey = (channelId: string) => `youtube.speed.${channelId}`;
