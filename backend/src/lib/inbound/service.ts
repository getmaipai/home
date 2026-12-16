// INBOUND-TELEGRAM-01 wiring (docs/plans/inbound-telegram-wiring-2026-12-16.md): a linked adult's Telegram message becomes a
// written turn in their own chat with `inbound` set, so no household data is read and no tool runs. Nothing here logs a message.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { inboundBindings, inboundCursor, people } from "@/db/schema";
import { isAdultRole } from "@/lib/audience";
import { createConversation } from "@/lib/conversationHistory";
import { tryConsume } from "@/lib/rateLimiter";
import { getHouseholdSettingValue } from "@/lib/settings";
import { sendTelegramMessage } from "@/lib/telegramChannel";
import { runTurnNext, type RunTurnNextOpts, type TurnImmediateResult } from "@/lib/turnMachine/turnNext";
import type { PersonRow } from "@/types";
import type { Surface } from "@/lib/turnShared";
import { redeemInboundPairing } from "./pairing";
import { pollOnce, type ReceiverDeps, type ReceiverEvent } from "./telegramReceiver";

const HOURLY = { capacity: 20, refillPerSecond: 20 / 3600 };
// A stranger gets two notices an hour at most, so they cannot spend the bot's send budget that alerts share.
const NOTICES = { capacity: 2, refillPerSecond: 2 / 3600 };
const SLOW_DOWN = "That is a lot of messages. Try again in a while.";

export type InboundDeps = {
  fetchFn?: ReceiverDeps["fetchFn"];
  send?: ReceiverDeps["send"];
  runTurn?: (actor: PersonRow, surface: Surface, text: string, opts: RunTurnNextOpts) => Promise<TurnImmediateResult>;
};

export const inboundEnabled = (): boolean => getHouseholdSettingValue("notifications.telegram.inbound") === true
  && Boolean(getHouseholdSettingValue("notifications.telegram.bot_token"));

export const linkedCount = (personId: string): number => db.select().from(inboundBindings).where(eq(inboundBindings.personId, personId)).all().length;
export const unlink = (personId: string): void => { db.delete(inboundBindings).where(eq(inboundBindings.personId, personId)).run(); };

const adult = (personId: string): PersonRow | null => {
  const person = db.select().from(people).where(eq(people.id, personId)).get();
  return person && !person.deletedAt && isAdultRole(person.role) ? person : null;
};

const noted = new Set<string>();

async function answer(event: Extract<ReceiverEvent, { kind: "decision" }>, deps: InboundDeps, send: ReceiverDeps["send"]): Promise<void> {
  if (event.decision.speaker !== "member" || !event.decision.personId) return;
  const person = adult(event.decision.personId);
  const binding = db.select().from(inboundBindings).where(eq(inboundBindings.externalId, event.senderId)).get();
  if (!person || !binding) return;
  if (!tryConsume(`telegram-in:${event.senderId}`, HOURLY)) {
    if (!noted.has(event.senderId)) { noted.add(event.senderId); await send(event.chatId, SLOW_DOWN); }
    return;
  }
  noted.delete(event.senderId);
  let conversationId = binding.conversationId;
  if (!conversationId) {
    const created = createConversation(person, { placement: "chat" });
    if (!created.ok) return;
    conversationId = created.value.id;
    db.update(inboundBindings).set({ conversationId }).where(eq(inboundBindings.externalId, event.senderId)).run();
  }
  const result = await (deps.runTurn ?? runTurnNext)(person, "chat", event.text.slice(0, 4000), { inbound: true, conversationId });
  if (result.ok && result.kind === "immediate") await send(event.chatId, result.value.reply.text);
}

/** One read of the bot's updates and the answers to them. Returns how long to wait before the next read. */
export async function runInboundOnce(deps: InboundDeps = {}): Promise<number> {
  if (!inboundEnabled()) return 30_000;
  const send = deps.send ?? sendTelegramMessage;
  const offset = db.select().from(inboundCursor).where(eq(inboundCursor.id, 1)).get()?.nextUpdate ?? 0;
  const read = await pollOnce({
    enabled: inboundEnabled,
    token: () => getHouseholdSettingValue("notifications.telegram.bot_token") as string | undefined,
    fetchFn: deps.fetchFn ?? ((url, init) => fetch(url, init)),
    // The person's role is read again before every answer, so a stored band is never trusted.
    bindings: () => db.select().from(inboundBindings).all().filter((row) => adult(row.personId)).map((row) => ({ externalId: row.externalId, personId: row.personId, band: "adult" as const, capabilities: [] })),
    redeem: redeemInboundPairing,
    send: async (chatId, text) => (tryConsume(`telegram-in-notice:${chatId}`, NOTICES) ? send(chatId, text) : false),
    onBinding: (binding) => {
      if (!adult(binding.personId)) return;
      db.insert(inboundBindings).values({ externalId: binding.externalId, personId: binding.personId, createdAt: new Date().toISOString() })
        .onConflictDoUpdate({ target: inboundBindings.externalId, set: { personId: binding.personId, conversationId: null } }).run();
    },
    offset,
  });
  // Stored before answering: a restart in the middle of a turn drops that answer rather than running it twice.
  db.insert(inboundCursor).values({ id: 1, nextUpdate: read.nextOffset }).onConflictDoUpdate({ target: inboundCursor.id, set: { nextUpdate: read.nextOffset } }).run();
  for (const event of read.events) if (event.kind === "decision") await answer(event, deps, send);
  return read.retryAfterMs ?? 500;
}

/** Keeps reading while the switch is on; while it is off it only looks at the switch, and Telegram is never called. */
export function startInboundLoop(): void {
  const tick = async (): Promise<void> => {
    let wait = 5000;
    try { wait = await runInboundOnce(); } catch (error) { console.error("[telegram-in] a read failed:", error instanceof Error ? error.name : "unknown"); }
    setTimeout(() => void tick(), wait).unref();
  };
  setTimeout(() => void tick(), 10_000).unref();
}
