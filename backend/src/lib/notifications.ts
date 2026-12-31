// The notification system (2026-09-05), scoped to what the hub can
// really deliver today. getmaipai/.github/docs/NOTIFICATIONS.md is the
// full org standard (platform plan 2.6); this is a real, working slice
// of it, not the whole thing, the same "narrower than the full
// description, same discipline as every other slice" call
// lib/scheduler.ts's own header made for jobs. Not a spec 3.1 record
// type - hub-internal, like scheduledJobs/commands (see
// db/schema.ts's notificationDeliveries comment).
//
// What's real here: declared types (lib/notificationTypes.ts), a
// household-wide `admins`, `adults`, `household`, and `person` audiences, three channels (`in_app` -
// the pending list, always on - `telegram`, opt-in - and `robot`, enabled
// per person for time-sensitive types), a non-
// configurable type that always fires regardless of preference, and a
// thirty-day-center-shaped read/dismiss history (routes/notifications.ts).
//
// What's deferred, named rather than half-built: the `passive`
// digest batching (every level delivers immediately today; a `passive`
// type is stored and readable the same as the others, just not yet
// batched into a scheduled digest), browser push / Go / TV overlay, and a real
// `parents_of_child` audience (Person has no parent/guardian link -
// lib/notificationTypes.ts's own comment on why `adults` stands in).
// Package-declared notification types are a real extension point, not
// built: a package would register its own NotificationType the same way
// core's are declared, and get its own settings-key toggle through its
// manifest's `config[]` (already-spec'd, docs/SETTINGS.md), not by
// editing this file.
import { queueRobotNotice } from "@/lib/robotNotices";
import { robotQuiet } from "@/lib/robotQuiet";
import { isAdultRole } from "@/lib/audience";
import { assistantNameFor } from "@/lib/assistantName";
import { eq, and, isNull, inArray, desc, lte } from "drizzle-orm";
import { db } from "@/db";
import { conversationTurns, deviceCommands, devices, notificationDeliveries, notificationHolds, people, webPushDevices } from "@/db/schema";
import { newNotificationId } from "@/lib/id";
import { getSettingValueForPerson, getHouseholdSettingValue } from "@/lib/settings";
import { sendTelegramMessage } from "@/lib/telegramChannel";
import { barkConfigured, sendBarkMessage } from "@/lib/barkChannel";
import { speakerAgeBand } from "@/lib/ageBand";
/** Installed at startup by noticeReadAloud, which imports this module (a direct import would be a cycle). */
type NoticeSpeaker = (type: NotificationType, recipient: PersonRow, line: string, now: Date) => unknown;
let noticeSpeaker: NoticeSpeaker | null = null;
export function registerNoticeSpeaker(next: NoticeSpeaker | null): void { noticeSpeaker = next; }
import { listActivePeople } from "@/lib/access";
import { getNotificationType, type NotificationChannel, type NotificationType } from "@/lib/notificationTypes";
import { issueDeviceCommand } from "@/lib/deviceCommands";
import { BYPASS_NOTIFICATION_TYPES, noteUnprompted, unpromptedSpent } from "@/lib/unpromptedBudget";
import { trackBackgroundWork } from "@/lib/backgroundWork";
import type { PersonRow } from "@/types";
import { isHoldableInQuietHours } from "@/lib/quietHoldClass";
import { instantAtLocal, wallClockMinutes, wallClockParts } from "@/lib/wallClock";
import { childQuietTime, daysOf, insideWindow } from "@/lib/childRest";
import { QUIET_HOURS_DAYS_KEY, QUIET_HOURS_ENABLED_KEY } from "@/settings/adultQuietKeys";
import { renderNotification, renderNotificationFor } from "@/lib/i18nServer";
import type { Result } from "@/lib/result";
import { isOwnerOrAdmin } from "@/lib/access";
import { notificationCompanionFor, notificationSenderById } from "@/lib/notificationCompanion";
import { unpromptedAllowed, type UnpromptedKind } from "@/lib/unpromptedDial";
import { unpromptedLevelOf } from "@/lib/proactivePause";
import { sendClosedPush, pruneClosedPushDevices } from "@/lib/closedBrowserPush";
import { closedPushNeeded } from "@/lib/closedPushNeeded";
import { closedPushWantedFor } from "@/lib/closedPushType";
import { codingChatConversation } from "@/lib/codingChatAddress";
import { codeAdmitted } from "@/lib/closedPushWaiting";

/** "Willow Family" for a household that set its family name, otherwise nothing: a household notice is then plain, neutral words. */
function householdVoiceName(): string | null {
  const name = String(getHouseholdSettingValue("household.family_name") ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
  return name === "" ? null : `${name} Family`;
}

function renderTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (match, name: string) => vars[name] ?? match);
}

function resolveRecipients(type: NotificationType, personId?: string): PersonRow[] {
  if (type.audience === "person") {
    if (!personId) return [];
    const row = db.select().from(people).where(and(eq(people.id, personId), isNull(people.deletedAt))).get();
    return row ? [row] : [];
  }
  const everyone = listActivePeople();
  if (type.audience === "household") return everyone;
  if (type.audience === "admins") return everyone.filter((p) => isOwnerOrAdmin(p));
  // Session C step 7 (session-c-brain-and-voice.md): a code review found
  // this used to share isMinorRole(role) with evaluateSafety()'s own
  // pre-step-7 check, so the two always agreed by construction. Now that
  // evaluateSafety() reads the real birthdate-derived band, a role-only
  // check here can DIVERGE from it - a minor mislabeled with an "adult"
  // role would be excluded from evaluateSafety()'s minor protections but
  // still counted as an eligible "adults" recipient, which for
  // safety.flagged_turn specifically means a minor could receive their
  // OWN (or a sibling's) flagged-turn notification, exactly the leak
  // notify_parent exists to prevent. The same band computation closes it
  // here too.
  const now = new Date();
  return everyone.filter((p) => speakerAgeBand(p, now) === "adult"); // "adults"
}

/** Which channels actually fire for one recipient. `in_app` always does
 * (it's the audit record, never gated - lib/notificationTypes.ts's own
 * header). `telegram` needs both the type's own channel set (or the
 * recipient's override, if the type is configurable) AND that recipient
 * to have actually linked a chat id - a household that never set up
 * Telegram, or a person who never linked their own chat, silently gets
 * `in_app` only, never an error.
 *
 * A code review (2026-09-05) found the original version returned
 * "telegram" here purely from the preference check, before this
 * function's own chat-id check even ran - so the persisted delivery row
 * (this return value's whole reason for existing, per trigger()'s own
 * "channels actually ATTEMPTED" contract) claimed Telegram was attempted
 * for every household that simply never finished linking a chat id,
 * which is the common case for the non-configurable safety type in
 * particular. `wantsChannel` and the chat-id lookup now both gate the
 * same return value, so a caller never has to re-derive "was it really
 * attempted" from this list a second time the way trigger() used to. */
function resolveChannelsFor(type: NotificationType, recipient: PersonRow): NotificationChannel[] {
  // PA5: the note carries mail-derived text, so the adult check is repeated here, whatever a stored value says.
  const adultOnly = (type.id === "brief.ready" || type.id === "mail.reply_arrived") && !(speakerAgeBand(recipient, new Date()) === "adult" && isAdultRole(recipient.role));
  const wantsTelegram = adultOnly ? false : type.configurable
    ? (getSettingValueForPerson(recipient.id, `notifications.${type.id}.telegram`) as boolean | undefined) ??
      type.defaultChannels.includes("telegram")
    : type.defaultChannels.includes("telegram");
  const channels: NotificationChannel[] = ["in_app"];
  if (wantsTelegram) {
    const chatId = getSettingValueForPerson(recipient.id, "notifications.telegram.chat_id") as string | undefined;
    if (chatId) channels.push("telegram");
  }
  const wantsBark = adultOnly ? false : type.configurable
    ? (getSettingValueForPerson(recipient.id, `notifications.${type.id}.bark`) as boolean | undefined) ?? false
    : false;
  if (wantsBark && barkConfigured(recipient.id)) channels.push("bark");
  if (type.level === "time_sensitive" &&
      getSettingValueForPerson(recipient.id, "notifications.time_sensitive.robot") === true) {
    const robots = db.select({ id: devices.id }).from(devices)
      .where(and(eq(devices.personId, recipient.id), eq(devices.kind, "robot"))).all();
    // FEEL-6: a spoken notice draws on the person's one hourly budget for speaking first; alarms and safety alerts never do.
    if (robots.length && (BYPASS_NOTIFICATION_TYPES.has(type.id) || !unpromptedSpent(recipient.id))) channels.push("robot");
  }
  return channels;
}

export interface TriggerOptions {
  /** Narrow or choose the delivery channels for this one invocation. in_app remains mandatory. */
  channels?: readonly NotificationChannel[];
  link?: string;
  /** Stable producer event identity. The notification store deduplicates
   * this key per type and recipient, including after a Home restart. */
  repeatKey?: string;
  /** Required when `type.audience === "person"`, ignored otherwise. */
  personId?: string;
  /** Explicit recipient for producers that route one declared event to a known person or admins. */
  recipientId?: string;
  /** Which OTHER person this notification is about, when it's about one -
   * stored on every delivery row this call creates regardless of
   * audience, so a caller that fires the same notification repeatedly
   * about DIFFERENT people (personLifecycle.ts's applyAgeBandChanges(),
   * say) can de-duplicate on this instead of matching rendered text. */
  subjectPersonId?: string;
  /** getmaipai/home#64: which turn this notification is about (`memory.
   * updated`'s own case) - lets a client correlate a delivery back to a
   * specific rendered message, the same reason subjectPersonId exists. */
  subjectTurnId?: string;
  subjectJobId?: string;
  /** Words sent to Telegram in place of the alert's own fixed line (a reply summary for an adult who opted in). */
  telegramText?: string;
  /** Deliver no earlier than this time (a person who wants reply alerts once, in the morning). */
  holdUntil?: string;
  /** The memory record ids a `memory.updated` delivery is actually
   * about (what `remember()`/`supersede()` returned), so chatMemoryChip.tsx
   * has real ids to link to (`/memory?ids=...`) without a second query. */
  memoryIds?: readonly string[];
  /** NOTIFY-SHARE-01: drops one person from the resolved recipient list
   * after audience resolution - for a `household`, `adults`, or `admins` audience
   * type fired BY one of its own members about their own action (a
   * share to "household"), so the person who just did the thing doesn't
   * also get told they did it. Never needed for a `person`-audience
   * type, whose one recipient is already named by `personId`, not
   * derived from "everyone." */
  excludePersonId?: string;
  /** NOTIFY-SHARE-02 (docs/plans/people-profile-2026-09-26.md): who
   * actually did the thing this notification is about, checked against
   * each resolved recipient's OWN `notifications.file_shared.muted_senders`
   * list before delivery - the per-sender mute list's own "read by the
   * trigger before it dispatches" contract (the design record's exact
   * words) lives here so it applies the same way regardless of which
   * file.shared_with_* type fired, or whether the recipient was found
   * via `personId` or via the household fan-out. Distinct from
   * `subjectPersonId` (which is stored on the delivery row for every
   * caller of that field, safety and lifecycle types included): this one
   * filters recipients and is meaningful only for a type a person can
   * actually mute a sender of - today, only shares.ts's own two callers
   * ever pass it. */
  mutedSenderId?: string;
  /** COMP-03: the companion a task's notice is sent as (sender identity only, never voice text). A companion that is gone falls back to the usual sender. */
  senderCompanionId?: string | null;
}

/** NOTIFY-SHARE-02's one settings key (settings/notificationKeys.ts):
 * read here, not re-declared as a string literal at each call site,
 * since `getSettingValueForPerson`'s callers below and shares.ts's own
 * eventual settings-page usage both need to agree on the exact key. */
const MUTED_SENDERS_KEY = "notifications.file_shared.muted_senders";

function hasMutedSender(recipientId: string, senderId: string): boolean {
  const muted = getSettingValueForPerson(recipientId, MUTED_SENDERS_KEY);
  return Array.isArray(muted) && muted.includes(senderId);
}

/** Renders and delivers one declared notification to its whole audience.
 * Never throws: a channel failure is logged into the delivery row's own
 * `channels` list (which channels were actually ATTEMPTED, not which
 * succeeded - lib/telegramChannel.ts's sendTelegramMessage() already
 * swallows its own failures) rather than raised, since notifying is
 * always a side effect of something else that already happened and
 * must never fail the thing that triggered it. */
export async function trigger(typeId: string, vars: Record<string, string> = {}, opts: TriggerOptions = {}): Promise<void> {
  const type = getNotificationType(typeId);
  if (!type) {
    console.error(`[notifications] trigger() called with an undeclared type: ${typeId}`);
    return;
  }
  // A code review (2026-09-27) found this applying unconditionally: a
  // future `person`-audience caller passing `excludePersonId ===
  // personId` would silently zero out its own one resolved recipient.
  // Scoped to `household`/`adults` (the only audiences it's meant for,
  // per this option's own doc comment) so a `person`-audience type's one
  // named recipient is never touched by it.
  const resolved = opts.recipientId
    ? db.select().from(people).where(and(eq(people.id, opts.recipientId), isNull(people.deletedAt))).all()
    : resolveRecipients(type, opts.personId);
  const afterExclude = type.audience === "person" ? resolved : resolved.filter((r) => r.id !== opts.excludePersonId);
  const recipients = opts.mutedSenderId ? afterExclude.filter((r) => !hasMutedSender(r.id, opts.mutedSenderId!)) : afterExclude;
  // The English text kept on the row comes from the same typed line the channels render (so "Alarm" alone for an unlabelled alarm);
  // a type with no typed line, or a value it needs missing, keeps the package's own template.
  const text = renderNotification(type.id, vars, "en-US") ?? renderTemplate(type.template, vars);

  for (const recipient of recipients) {
    const dialKind: UnpromptedKind | null = type.id.startsWith("safety.") || type.id.endsWith("_alarm") || type.id === "house.care_sensor"
      ? null
      : ["remind.due", "alarm.due", "timer.done", "task.failed"].includes(type.id) ? "requested"
      : type.id === "robot.offer_missed" ? "suggestion"
      : type.id.startsWith("memory.") || type.householdVoice ? "update"
      : type.audience === "person" && type.level === "passive" ? "update"
      : null;
    if (dialKind) {
      if (!unpromptedAllowed(unpromptedLevelOf(recipient.id), dialKind)) continue;
    }
    // HOME-02: a household notice speaks as the household (its family name when one is set), never as one person's companion.
    const named = type.householdVoice ? householdVoiceName() : assistantNameFor(recipient.id);
    const line = named ? `${named}: ${text}` : text;
    if (opts.repeatKey && db.select({ id: notificationDeliveries.id }).from(notificationDeliveries)
      .where(and(eq(notificationDeliveries.typeId, type.id), eq(notificationDeliveries.recipientId, recipient.id), eq(notificationDeliveries.repeatKey, opts.repeatKey))).get()) continue;
    const now = new Date();
    if (opts.holdUntil && new Date(opts.holdUntil) > now) {
      db.insert(notificationHolds).values({ id: newNotificationId(), typeId: type.id, recipientId: recipient.id, text: line, values: JSON.stringify(vars), options: JSON.stringify(opts), deliverAfter: opts.holdUntil }).run();
      continue;
    }
    if (type.level === "immediate") {
      await deliver(type, recipient, line, vars, opts, now);
      continue;
    }
    // An alarm the person set for themselves rings at its time, so a 6:30 alarm is not held to the
    // end of quiet hours. A child's alarm still waits (the hours an admin set bind a child).
    if (!isHoldableInQuietHours(type.id) && ["adult", "teen"].includes(speakerAgeBand(recipient, now))) {
      await deliver(type, recipient, line, vars, opts, now);
      continue;
    }
    const quiet = quietHours(recipient, now);
    if (quiet.active) {
      const duplicateHold = opts.repeatKey && db.select().from(notificationHolds).where(and(eq(notificationHolds.typeId, type.id), eq(notificationHolds.recipientId, recipient.id))).all().some((h) => (JSON.parse(h.options) as TriggerOptions).repeatKey === opts.repeatKey);
      if (!duplicateHold) db.insert(notificationHolds).values({ id: newNotificationId(), typeId: type.id, recipientId: recipient.id, text: line, values: JSON.stringify(vars), options: JSON.stringify(opts), deliverAfter: quiet.endAt.toISOString() }).run();
      continue;
    }
    await deliver(type, recipient, line, vars, opts, now);
  }
}

// Quiet hours hold only the notice types classified "hold" in lib/quietHoldClass.ts (an allowlist: anything else rings through for an adult or a teen).
const QUIET_FROM = "quiet_hours.from";
const QUIET_TO = "quiet_hours.to";
function validTime(value: unknown): number | undefined {
  if (typeof value !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return undefined;
  const [hour, minute] = value.split(":").map(Number);
  return hour! * 60 + minute!;
}

/** The next 08:00 on the recipient's own clock. */
export function nextMorning(recipient: PersonRow, now: Date): Date {
  const zoneValue = getSettingValueForPerson(recipient.id, "time.time_zone");
  const current = wallClockMinutes(now, typeof zoneValue === "string" ? zoneValue : undefined);
  const minutes = (8 * 60 - current + 1440) % 1440 || 1440;
  return new Date(now.getTime() - (now.getSeconds() * 1000 + now.getMilliseconds()) + minutes * 60_000);
}

export function quietHours(recipient: PersonRow, now: Date): { active: boolean; endAt: Date } {
  const householdFrom = validTime(getHouseholdSettingValue(`household.${QUIET_FROM}`)) ?? 21 * 60;
  const householdTo = validTime(getHouseholdSettingValue(`household.${QUIET_TO}`)) ?? 7 * 60;
  const personFromValue = getSettingValueForPerson(recipient.id, `person.${QUIET_FROM}`);
  const personToValue = getSettingValueForPerson(recipient.id, `person.${QUIET_TO}`);
  const personFrom = validTime(personFromValue);
  const personTo = validTime(personToValue);
  const ownHours = ["adult", "teen"].includes(speakerAgeBand(recipient, now));
  const from = ownHours ? personFrom ?? householdFrom : householdFrom;
  const to = ownHours ? personTo ?? householdTo : householdTo;
  const zoneValue = getSettingValueForPerson(recipient.id, "time.time_zone");
  const zone = typeof zoneValue === "string" ? zoneValue : undefined;
  const current = wallClockMinutes(now, zone);
  let active = from === to ? true : from < to ? current >= from && current < to : current >= from || current < to;
  // HOME-05: only an adult's own choices below; a teen's and a child's hours are never switched off or narrowed by them.
  if (speakerAgeBand(recipient, now) === "adult") {
    if (getSettingValueForPerson(recipient.id, QUIET_HOURS_ENABLED_KEY) === false) return { active: false, endAt: now };
    const days = daysOf(getSettingValueForPerson(recipient.id, QUIET_HOURS_DAYS_KEY));
    if (personFrom !== undefined && personTo !== undefined && days.size > 0 && days.size < 7) {
      // Start and end the same time already means quiet all day; with a day list it is all day on the listed days.
      const weekday = wallClockParts(now, zone).weekday;
      active = from === to ? days.has(weekday) : insideWindow({ from, to, days }, weekday, current);
    }
  }
  const clock = wallClockParts(now, zone);
  const floored = new Date(now.getTime() - (now.getSeconds() * 1000 + now.getMilliseconds()));
  // The window ends at the next `to` on the person's own clock (a date plus a time, so a clock change cannot move it by an hour)...
  let endAt = instantAtLocal(zone, clock.year, clock.month, clock.day + (to > current ? 0 : 1), to, floored);
  // ...except a from == to window with listed days, which is those whole days and ends when the next unlisted day begins.
  if (active && from === to && speakerAgeBand(recipient, now) === "adult" && personFrom !== undefined && personTo !== undefined) {
    const days = daysOf(getSettingValueForPerson(recipient.id, QUIET_HOURS_DAYS_KEY));
    if (days.size > 0 && days.size < 7) {
      let k = 1;
      while (days.has((clock.weekday + k) % 7)) k++;
      endAt = instantAtLocal(zone, clock.year, clock.month, clock.day + k, 0, floored);
    }
  }
  // HOME-05: a guardian's quiet time for this child or teen is the same quiet: nothing the companion starts on its own gets through.
  const rest = childQuietTime(recipient, now);
  if (rest.active) {
    const restEnd = new Date(now.getTime() - (now.getSeconds() * 1000 + now.getMilliseconds()) + rest.minutesLeft * 60_000);
    return { active: true, endAt: active && endAt > restEnd ? endAt : restEnd };
  }
  return { active, endAt };
}

async function deliver(type: NotificationType, recipient: PersonRow, text: string, vars: Record<string, string>, opts: TriggerOptions, now: Date): Promise<void> {
    const channels = opts.channels
      ? resolveChannelsFor(type, recipient).filter((channel) => channel === "in_app" || opts.channels!.includes(channel))
      : resolveChannelsFor(type, recipient);
    const notificationId = newNotificationId();
    if (channels.includes("telegram")) {
      // resolveChannelsFor() only ever includes "telegram" once it has
      // already confirmed a real chat id exists, so this is never
      // undefined in practice - re-reading it here (rather than having
      // that function return it alongside the channel list) keeps the
      // settings lookup in exactly one place.
      const chatId = getSettingValueForPerson(recipient.id, "notifications.telegram.chat_id") as string;
      // I18N-B1: Telegram has no client to translate, so the line is rendered here in the recipient's language; the English text is the fallback.
      await sendTelegramMessage(chatId, opts.telegramText ?? renderNotificationFor(recipient, type.id, vars, now) ?? text);
    }
    if (channels.includes("bark")) {
      const level = type.id === "alarm.due" || type.id === "remind.due" ? "timeSensitive" : "active";
      const title = type.id === "alarm.due" ? "Alarm" : type.id === "remind.due" ? "Reminder" : "Timer";
      await sendBarkMessage(recipient.id, title, renderNotificationFor(recipient, type.id, vars, now) ?? text, level, type.id === "alarm.due");
    }
    db.insert(notificationDeliveries)
      .values({
        id: notificationId,
        typeId: type.id,
        recipientId: recipient.id,
        text,
        values: JSON.stringify(vars),
        channels: JSON.stringify(channels),
        createdAt: now.toISOString(),
        subjectPersonId: opts.subjectPersonId ?? null,
        subjectTurnId: opts.subjectTurnId ?? null,
        subjectJobId: opts.subjectJobId ?? null,
        memoryIds: opts.memoryIds ? JSON.stringify(opts.memoryIds) : null,
        repeatKey: opts.repeatKey ?? null,
        senderCompanionId: opts.senderCompanionId ?? null,
      })
      .run();
    // Closed browser alerts are a bodyless opt-in relay. The service worker
    // supplies the fixed line locally; no notification text or URL leaves Home.
    pruneClosedPushDevices(now.getTime());
    const pushDevices = db.select({ deviceId: webPushDevices.deviceId, lastSeenAt: webPushDevices.lastSeenAt }).from(webPushDevices)
      .where(eq(webPushDevices.personId, recipient.id)).all();
    // CODE-NOTIFY-02: a type may opt out (`closedPush: false`) and a person may turn coding alerts off; every other type pushes as before.
    const pushWanted = closedPushWantedFor(type, (key) => getSettingValueForPerson(recipient.id, key), () => codeAdmitted(recipient));
    for (const pushDevice of pushWanted ? pushDevices : []) {
      try { if (closedPushNeeded(pushDevices.length, null, now.getTime())) void sendClosedPush(recipient.id, pushDevice.deviceId, 1).catch((error) => console.warn(`[notifications] closed browser push failed: ${(error as Error).message}`)); }
      catch (error) { console.warn(`[notifications] closed browser push failed: ${(error as Error).message}`); }
    }
    noticeSpeaker?.(type, recipient, text, now);
    if (channels.includes("robot")) {
      if (!BYPASS_NOTIFICATION_TYPES.has(type.id)) noteUnprompted(recipient.id);
      const robots = db.select({ id: devices.id }).from(devices)
        .where(and(eq(devices.personId, recipient.id), eq(devices.kind, "robot"))).all();
      const payload = type.privacy === false
        ? { notification_id: notificationId, person_id: recipient.id, text }
        : { notification_id: notificationId, person_id: recipient.id, form: "waiting" as const };
      for (const robot of robots) {
        // Alarms, timers and safety alerts still reach a quiet robot.
        const urgent = BYPASS_NOTIFICATION_TYPES.has(type.id) || type.id.startsWith("safety.") || type.id.startsWith("urgent.") || type.id.endsWith("_alarm");
        if (!urgent && robotQuiet(robot.id, now.getTime())) continue;
        try {
          issueDeviceCommand(robot.id, "notify", payload);
          if ("text" in payload) queueRobotNotice(robot.id, { id: notificationId, text, urgent });
        } catch (error) {
          console.error(`[notifications] robot delivery failed for ${notificationId}: ${(error as Error).message}`);
        }
      }
    }
}

/** Deliver durable notifications once their recipient's quiet hours have ended. */
export async function deliverHeldNotifications(now = new Date()): Promise<number> {
  const held = db.select().from(notificationHolds).where(lte(notificationHolds.deliverAfter, now.toISOString())).all();
  for (const row of held) {
    try {
    const type = getNotificationType(row.typeId);
    const recipient = db.select().from(people).where(and(eq(people.id, row.recipientId), isNull(people.deletedAt))).get() as PersonRow | undefined;
    if (!recipient || !type) { db.delete(notificationHolds).where(eq(notificationHolds.id, row.id)).run(); continue; }
    const quiet = quietHours(recipient, now);
    if (type.level === "immediate" || !quiet.active) {
      const opts = JSON.parse(row.options) as TriggerOptions;
      const duplicate = opts.repeatKey && db.select({ id: notificationDeliveries.id }).from(notificationDeliveries).where(and(eq(notificationDeliveries.typeId, type.id), eq(notificationDeliveries.recipientId, recipient.id), eq(notificationDeliveries.repeatKey, opts.repeatKey))).get();
      if (!duplicate) await deliver(type, recipient, row.text, row.values ? (JSON.parse(row.values) as Record<string, string>) : {}, opts, now);
      db.delete(notificationHolds).where(eq(notificationHolds.id, row.id)).run();
    } else db.update(notificationHolds).set({ deliverAfter: quiet.endAt.toISOString() }).where(eq(notificationHolds.id, row.id)).run();
    } catch (error) { console.error(`[notifications] held delivery failed for ${row.id}: ${(error as Error).message}`); }
  }
  return held.length;
}

/** Fires `safety.flagged_turn` for one evaluateSafety() result, fire-and-
 * forget - the exact same three-line shape the turn machine,
 * runTurn()'s output check, and gateOutputSafety() each wrote out by hand
 * (a code review, 2026-09-06, found a fourth copy of it landing in
 * routes/llm.ts the same day). `logPrefix` keeps each caller's own
 * console.error label (`[turn]`, `[llm]`) rather than forcing one on all
 * of them. Never awaited by the caller: notifying a parent must never add
 * latency to, or be able to fail, whatever triggered it - trigger() itself
 * already never throws; this only adds the same guarantee for a promise
 * rejection. */
export function notifyIfFlagged(
  actor: Pick<PersonRow, "displayName">,
  safety: { notify_parent: boolean; categories: string[] },
  logPrefix: string,
): void {
  if (!safety.notify_parent) return;
  trackBackgroundWork(
    trigger("safety.flagged_turn", { childName: actor.displayName, categories: safety.categories.join(", ") }).catch((err: unknown) =>
      console.error(`${logPrefix} safety.flagged_turn notification failed: ${(err as Error).message}`),
    ),
  );
}

export interface NotificationDeliveryView {
  id: string;
  typeId: string;
  level: "immediate" | "time_sensitive" | "passive";
  text: string;
  /** I18N-B1: the values the line was built from; with `typeId` the bell renders it in the viewer's language. Null on rows older than the column (show `text`). */
  values: Record<string, string> | null;
  channels: NotificationChannel[];
  createdAt: string;
  readAt: string | null;
  dismissedAt: string | null;
  subjectTurnId: string | null;
  subjectJobId?: string | null;
  link: string | null;
  memoryIds: string[] | null;
  action?: { kind: "open_screen"; screen: string } | { kind: "open_conversation"; conversationId: string } | null;
  /** Whether the shell's NotificationBell fires a Toast for this delivery,
   * declared once on NotificationType (lib/notificationTypes.ts) and
   * carried here so the frontend reads one field instead of string-matching
   * its own copy of the registry. An undeclared typeId (a package that
   * registered a type whose manifest predates the field) is treated as
   * `true` - toasting is the least surprising default. */
  toast: boolean;
  sender: { name: string; companion_id: string } | null;
  /** MEM-09: plain buttons a notice carries, each wired to its own route (follow_through_off, follow_through_mute). */
  actions?: Array<"follow_through_off" | "follow_through_mute">;
}

/** A coding alert's session id, validated so a bad value never lands in a screen path. */
const CODING_SESSION_OK = /^[A-Za-z0-9_-]+$/;
const BROWSER_SESSION_OK = /^[a-z0-9][a-z0-9-]{5,39}$/;

function toView(row: typeof notificationDeliveries.$inferSelect): NotificationDeliveryView {
  const values = row.values ? (JSON.parse(row.values) as Record<string, string>) : null;
  const codingSession = (row.typeId === "coding.needs_you" || row.typeId === "coding.session_done" || row.typeId === "coding.session_failed") && values?.session && CODING_SESSION_OK.test(values.session) ? values.session : null;
  const codingChat = codingSession ? codingChatConversation(row.recipientId, codingSession) : null; // the same single lookup the closed-phone route uses
  // A reply summary or a finished task opens the chat it was written in, looked up from the turn it points at.
  const summaryConversation = (row.typeId === "mail.reply_arrived" || row.typeId === "task.finished") && row.subjectTurnId
    ? db.select({ conversationId: conversationTurns.conversationId }).from(conversationTurns).where(eq(conversationTurns.id, row.subjectTurnId)).get()?.conversationId ?? null
    : null;
  const type = getNotificationType(row.typeId);
  // A sender is meaningful only for a private, person-audience delivery. Resolve from
  // this row's recipient, never from subjectPersonId or another household member.
  const recipient = type?.audience === "person" && !type.householdVoice
    ? db.select().from(people).where(and(eq(people.id, row.recipientId), isNull(people.deletedAt))).get() as PersonRow | undefined
    : undefined;
  const carried = recipient && row.senderCompanionId ? notificationSenderById(row.senderCompanionId) : null;
  const companion = recipient ? notificationCompanionFor(recipient) : null;
  const sender = carried ? { name: carried.display_name, companion_id: carried.id }
    : companion ? { name: assistantNameFor(recipient!.id) ?? companion.display_name, companion_id: companion.id } : null;
  return {
    id: row.id,
    typeId: row.typeId,
    level: getNotificationType(row.typeId)?.level ?? "passive",
    text: row.text,
    values,
    channels: JSON.parse(row.channels) as NotificationChannel[],
    createdAt: row.createdAt,
    readAt: row.readAt,
    dismissedAt: row.dismissedAt,
    subjectTurnId: row.subjectTurnId,
    ...(row.subjectJobId ? { subjectJobId: row.subjectJobId } : {}),
    memoryIds: row.memoryIds ? (JSON.parse(row.memoryIds) as string[]) : null,
    link: values?.link ?? getNotificationType(row.typeId)?.link ?? null,
    ...(row.typeId === "browser.needs_you" ? { action: { kind: "open_screen" as const, screen: values?.session && BROWSER_SESSION_OK.test(values.session) ? `browser?session=${encodeURIComponent(values.session)}` : "browser" } } : {}),
    // CODE-NOTIFY-01 (alert link): a coding alert opens the session it waits on.
    // CODE-NOTIFY-02: the action is the session's chat; a session with no chat yet opens through the old address, which redirects.
    ...(codingSession ? { action: codingChat ? { kind: "open_conversation" as const, conversationId: codingChat } : { kind: "open_screen" as const, screen: `apps/code/${codingSession}` } } : {}),
    ...(summaryConversation ? { action: { kind: "open_conversation" as const, conversationId: summaryConversation } } : {}),
    toast: getNotificationType(row.typeId)?.toast ?? true,
    sender,
    ...(row.typeId === "memory.follow_through" ? { actions: ["follow_through_off" as const, "follow_through_mute" as const] } : {}),
  };
}

/** A person's own pending list: not dismissed, newest first - the "toast"
 * surface and the "pending list" surface are the same underlying rows,
 * read the same way; a client tells them apart by which of these it has
 * already shown (see docs/dev.md's writeup for the exact contract). */
export function listPending(actor: PersonRow): NotificationDeliveryView[] {
  return db
    .select()
    .from(notificationDeliveries)
    .where(and(eq(notificationDeliveries.recipientId, actor.id), isNull(notificationDeliveries.dismissedAt)))
    .orderBy(desc(notificationDeliveries.createdAt))
    .all()
    .map(toView);
}

/** The thirty-day center (org doc: "A thirty-day center per person with
 * the digest expanded"): every delivery, dismissed or not, newest first.
 * Actual thirty-day pruning isn't built yet (no retention job for this
 * table - a real, named gap, the same shape conversation history's own
 * ninety-day retention had before runRetention() existed for it). */
export function listHistory(actor: PersonRow): NotificationDeliveryView[] {
  return db
    .select()
    .from(notificationDeliveries)
    .where(eq(notificationDeliveries.recipientId, actor.id))
    .orderBy(desc(notificationDeliveries.createdAt))
    .all()
    .map(toView);
}

// `S` defaults to the union `ownedDelivery()` itself produces; a caller
// with a genuinely narrower real range (neither markRead() nor dismiss()
// below ever return anything but what ownedDelivery() gives them, so
// both stay the default) declares its own S the way
// lib/issues.ts's IssueOpResult<T, S> does, for the identical reason:
// routes/notifications.ts's converted @hono/zod-openapi handlers need
// each function's response `responses` map to describe what it can
// really return, not a broader shared type's ceiling.
export type NotificationOpResult<T, S extends number = 403 | 404> = Result<T, S>;

function ownedDelivery(actor: PersonRow, id: string): NotificationOpResult<typeof notificationDeliveries.$inferSelect> {
  const row = db.select().from(notificationDeliveries).where(eq(notificationDeliveries.id, id)).get();
  if (!row) return { ok: false, status: 404, error: `no notification ${id}` };
  if (row.recipientId !== actor.id) return { ok: false, status: 403, error: "not your notification" };
  return { ok: true, value: row };
}

export function markRead(actor: PersonRow, id: string): NotificationOpResult<NotificationDeliveryView> {
  const found = ownedDelivery(actor, id);
  if (!found.ok) return found;
  if (!found.value.readAt) {
    db.update(notificationDeliveries).set({ readAt: new Date().toISOString() }).where(eq(notificationDeliveries.id, id)).run();
  }
  return { ok: true, value: toView({ ...found.value, readAt: found.value.readAt ?? new Date().toISOString() }) };
}

export function dismiss(actor: PersonRow, id: string): NotificationOpResult<{ id: string }> {
  const found = ownedDelivery(actor, id);
  if (!found.ok) return found;
  db.update(notificationDeliveries).set({ dismissedAt: new Date().toISOString() }).where(eq(notificationDeliveries.id, id)).run();
  return { ok: true, value: { id } };
}

/** Lane 15: the bell popover's "Dismiss all", the history page's own
 * "Clear all" and multi-select "Dismiss selected", all backed by this
 * one route instead of history's own client-side loop over dismiss()
 * (NotificationsPage.tsx's own former header explained why that loop
 * was the honest choice when no batch route existed - this is that
 * route). Always scoped to the actor's own notifications, the same
 * "inherently personal, no admin-sees-all" posture every other function
 * here already holds; an id in `ids` that belongs to someone else, or
 * doesn't exist, is silently excluded rather than erroring the whole
 * call, the same shape the batch memory-forget route already uses for
 * a partial id list. Only ever touches rows still pending
 * (`dismissedAt` null) - `all: true` dismisses "everything currently
 * pending", not "every row in history", and an id already dismissed by
 * an earlier call is excluded rather than re-stamped, so the returned
 * count always means "how many actually changed just now". One
 * transaction: every row's own dismissedAt is stamped together, so a
 * reader who lists pending mid-call never sees a partially-cleared
 * list. */
export function dismissMany(actor: PersonRow, selector: { ids: string[] } | { all: true }): NotificationOpResult<{ count: number }, never> {
  return db.transaction((tx) => {
    // One UPDATE ... RETURNING, not a SELECT to find the rows followed
    // by a second UPDATE against the id list it found - a review caught
    // the two-query version doing an extra SQLite round trip (and
    // re-serializing the id list back through JS) for no behavioral
    // difference, inside a transaction already holding the write lock.
    const where =
      "all" in selector
        ? and(eq(notificationDeliveries.recipientId, actor.id), isNull(notificationDeliveries.dismissedAt))
        : and(eq(notificationDeliveries.recipientId, actor.id), inArray(notificationDeliveries.id, selector.ids), isNull(notificationDeliveries.dismissedAt));
    const dismissed = tx
      .update(notificationDeliveries)
      .set({ dismissedAt: new Date().toISOString() })
      .where(where)
      .returning({ id: notificationDeliveries.id })
      .all();
    return { ok: true, value: { count: dismissed.length } };
  });
}
