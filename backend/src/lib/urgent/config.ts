// CL-URGENT: what an adult may change for each urgent kind, and the refusals that keep the three locked kinds on.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people, urgentKindConfig } from "@/db/schema";
import { isAdultRole, isGuestRole, audienceBand } from "@/lib/audience";
import type { NotificationLevel } from "@/lib/notificationTypes";
import type { Result } from "@/lib/result";
import { KIND_RULES, isUrgentKind, type UrgentKind } from "./catalog";
import type { PersonRow } from "@/types";

export interface KindConfig { kind: UrgentKind; enabled: boolean; level: NotificationLevel; recipients: string[] | null; thresholdRaise: number }
export const MAX_ADULT_RAISE = 0.1;

export function getKindConfig(kind: UrgentKind): KindConfig {
  const row = db.select().from(urgentKindConfig).where(eq(urgentKindConfig.kind, kind)).get();
  const level = row?.level === "time_sensitive" && kind === "stranger" ? "time_sensitive" : "immediate";
  return { kind, enabled: KIND_RULES[kind].control === "switchable" ? row?.enabled ?? true : true, level, recipients: row?.recipients ? (JSON.parse(row.recipients) as string[]) : null, thresholdRaise: row?.thresholdRaise ?? 0 };
}

const label = (kind: UrgentKind) => kind.replaceAll("_", " ");
export interface KindPatch { enabled?: boolean; level?: string; recipients?: string[] | null; thresholdRaise?: number }
type ConfigResult = Result<KindConfig, 400 | 409>;
const refuse = (error: string): ConfigResult => ({ ok: false, status: 409, error });

/** The adults who may be told: owners, admins and adults, never a minor and never a guest on child controls. */
export function allAdults(): PersonRow[] {
  return (db.select().from(people).all() as PersonRow[]).filter((p) => !p.deletedAt && isAdultRole(p.role) && !isGuestRole(p.role) && audienceBand(p) === "adult");
}

export function setKindConfig(kindName: string, patch: KindPatch): ConfigResult {
  if (!isUrgentKind(kindName)) return { ok: false, status: 400, error: `"${kindName}" is not an urgent kind. The list is fixed: smoke, child_danger, fall, crying, stranger, self_harm, injury.` };
  const kind = kindName;
  const rule = KIND_RULES[kind];
  const current = getKindConfig(kind);
  if (rule.control === "fixed") return refuse(`The ${label(kind)} alert cannot be turned off or changed. ${rule.why}`);
  if (patch.enabled === false && rule.control === "never_off") return refuse(`The ${label(kind)} alert cannot be turned off. ${rule.why} ${rule.instead}`);
  if (patch.level !== undefined && (kind !== "stranger" || !["immediate", "time_sensitive"].includes(patch.level)))
    return refuse(kind === "stranger" ? "A stranger alert is immediate or time_sensitive." : `The ${label(kind)} alert is always immediate. Only the stranger alert can be dropped to time_sensitive.`);
  let recipients = current.recipients;
  if (patch.recipients !== undefined) {
    if (patch.recipients === null) recipients = null;
    else {
      const adults = new Set(allAdults().map((p) => p.id));
      const kept = patch.recipients.filter((id) => adults.has(id));
      if (kept.length === 0) return refuse(`The ${label(kind)} alert needs at least one adult as a recipient. Name an adult, or send null to tell every adult.`);
      recipients = kept;
    }
  }
  if (patch.thresholdRaise !== undefined && (patch.thresholdRaise < 0 || patch.thresholdRaise > MAX_ADULT_RAISE))
    return refuse(`An adult can raise the ${label(kind)} threshold by at most ${MAX_ADULT_RAISE}. Use a value from 0 to ${MAX_ADULT_RAISE}.`);
  const next = {
    kind,
    enabled: patch.enabled ?? current.enabled,
    level: (patch.level as NotificationLevel | undefined) ?? current.level,
    recipients,
    thresholdRaise: patch.thresholdRaise ?? current.thresholdRaise,
  };
  const row = { kind, enabled: next.enabled, level: next.level, recipients: next.recipients ? JSON.stringify(next.recipients) : null, thresholdRaise: next.thresholdRaise, updatedAt: new Date().toISOString() };
  db.insert(urgentKindConfig).values(row).onConflictDoUpdate({ target: urgentKindConfig.kind, set: row }).run();
  return { ok: true, value: getKindConfig(kind) };
}
