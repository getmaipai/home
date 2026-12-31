// S5: the one quiet line of facts under a coding thread. Every number comes from the session's own messages (their times and usage parts); nothing is estimated, and no cost is shown.
import { i18n } from "@lingui/core";
import type { CodeMessage } from "./codeApi";

/** 950 tokens, 48k tokens, 1.3M tokens. */
export function tokenWords(n: number): string {
  if (n < 1000) return i18n._({ id: "{n} tokens", message: "{n} tokens", values: { n } });
  if (n < 1_000_000) return i18n._({ id: "{n}k tokens", message: "{n}k tokens", values: { n: Math.round(n / 1000) } });
  const m = Math.round(n / 100_000) / 10;
  return i18n._({ id: "{n}M tokens", message: "{n}M tokens", values: { n: m } });
}

const clock = (ms: number): string => {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  const two = (v: number) => String(v).padStart(2, "0");
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
};

const spanWords = (minutes: number): string | null => {
  if (minutes < 1) return null;
  if (minutes < 60) return i18n._({ id: "{n} min", message: "{n} min", values: { n: minutes } });
  const h = Math.floor(minutes / 60), m = minutes % 60;
  return m === 0 ? i18n._({ id: "{h} h", message: "{h} h", values: { h } }) : i18n._({ id: "{h} h {m} min", message: "{h} h {m} min", values: { h, m } });
};

function agoWords(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return i18n._({ id: "Active just now", message: "Active just now" });
  if (minutes < 60) return i18n._({ id: "Active {n} min ago", message: "Active {n} min ago", values: { n: minutes } });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours === 1 ? i18n._({ id: "Active 1 hour ago", message: "Active 1 hour ago" }) : i18n._({ id: "Active {n} hours ago", message: "Active {n} hours ago", values: { n: hours } });
  const days = Math.floor(hours / 24);
  return days === 1 ? i18n._({ id: "Active 1 day ago", message: "Active 1 day ago" }) : i18n._({ id: "Active {n} days ago", message: "Active {n} days ago", values: { n: days } });
}

/** "Working 2:40" while the session runs; "12 turns, 48k tokens, 6 min · Active 3 min ago" once it stops. Null when there is nothing true to say. */
export function activityLine({ messages, running, state, now, lastActivityAt, partial = false }: { messages: readonly CodeMessage[]; running: boolean; /** A session waiting for the person has no running clock. */ state?: string | undefined; now: number; lastActivityAt?: string | undefined; /** Only the newest page of a long transcript is loaded, so counts would be too small: say only when it was last active. */ partial?: boolean }): string | null {
  const users = messages.filter((m) => m.role === "user");
  if (users.length === 0) return null;
  if (state === "needs_you") return null;
  if (running) {
    const started = Date.parse(users[users.length - 1]!.created_at);
    if (!Number.isFinite(started) || now - started < 0 || now - started > 24 * 3_600_000) return null;
    return i18n._({ id: "Working {time}", message: "Working {time}", values: { time: clock(now - started) } });
  }
  const last = lastActivityAt ? Date.parse(lastActivityAt) : NaN;
  if (partial) return Number.isFinite(last) ? agoWords(now - last) : null;
  const times = messages.map((m) => Date.parse(m.created_at)).filter(Number.isFinite);
  const tokens = messages.reduce((sum, m) => sum + m.parts.reduce((s, p) => s + (p.type === "usage" ? p.input + p.output : 0), 0), 0);
  const turns = users.length === 1 ? i18n._({ id: "1 turn", message: "1 turn" }) : i18n._({ id: "{n} turns", message: "{n} turns", values: { n: users.length } });
  const span = times.length > 1 ? spanWords(Math.round((Math.max(...times) - Math.min(...times)) / 60_000)) : null;
  const facts = [turns, ...(tokens > 0 ? [tokenWords(tokens)] : []), ...(span ? [span] : [])].join(", ");
  return Number.isFinite(last) ? `${facts} · ${agoWords(now - last)}` : facts;
}
