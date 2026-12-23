// SOCIAL-ROBUST-04 (N3 of the bot-social-robustness design): the out-of-band ask with a fatigue limit.
// A consequential act (money, a lock, the garage, deleting, sending, settings) never finishes from a spoken yes on a shared robot. It parks an
// approval on a grown-up's own screen. This module limits how often a robot can bother them: one parked ask per robot, per action kind, per 10
// minutes. A repeat gets `asked_already` and no new notification; a denied ask stays denied for the window. Words, tone and persistence are not
// inputs: the same request gets the same answer the twentieth time. The state is the approvals table itself (no new store), and logs and
// returns carry reason codes, never the spoken words.
import { and, eq, gte } from "drizzle-orm";
import { db } from "@/db";
import { approvals, devices } from "@/db/schema";
import { requestApproval, type ApprovalView } from "@/lib/approvals";

export const ASK_WINDOW_MS = 10 * 60 * 1000;

/** How well the robot knew who asked, as the card words it. A closed list; the card never carries what was said. */
export const EVIDENCE_TEXT = {
  unrecognized: "a voice it did not recognize",
  claimed: "a voice that claimed a name it could not confirm",
  recognized: "a household member it recognized",
} as const;
export type AskEvidence = keyof typeof EVIDENCE_TEXT;

export type SocialAskOutcome =
  | { kind: "parked"; approval: ApprovalView }
  | { kind: "asked_already"; reason: "asked_already" }
  | { kind: "denied_recently"; reason: "denied_recently" };

export interface SocialAskInput {
  /** The robot's signed-in account holder; for an unrecognized voice the ask is filed under them but they did not make it. */
  actor: { id: string; displayName: string };
  deviceId: string;
  /** What the household calls the robot ("the kitchen robot"). */
  robotName: string;
  /** The closed action kind (`unlock`, `purchase`, `delete_list`...). */
  actionKind: string;
  /** A short phrase for the card ("Unlock the garage"). Words the hub chose, not what the speaker said. */
  actionLabel: string;
  evidence: AskEvidence;
  now?: Date;
}

/** Parks one ask per robot per action kind per window. Repeats make no row and no notification. */
export async function parkSocialAsk(input: SocialAskInput): Promise<SocialAskOutcome> {
  const now = input.now ?? new Date();
  const since = new Date(now.getTime() - ASK_WINDOW_MS).toISOString();
  const recent = db.select().from(approvals).where(and(eq(approvals.kind, "robot_action"), gte(approvals.createdAt, since))).all()
    .filter((row) => {
      const d = JSON.parse(row.details) as Record<string, unknown>;
      return d.device_id === input.deviceId && d.action_kind === input.actionKind;
    });
  if (recent.some((row) => row.status === "denied")) return { kind: "denied_recently", reason: "denied_recently" };
  if (recent.length > 0) return { kind: "asked_already", reason: "asked_already" };
  const made = await requestApproval(input.actor, "robot_action", {
    device_id: input.deviceId,
    robot: input.robotName,
    action_kind: input.actionKind,
    action_label: input.actionLabel,
    evidence: input.evidence,
    evidence_text: EVIDENCE_TEXT[input.evidence],
    speaker: input.evidence === "recognized" ? "recognized" : "unrecognized",
  });
  if (!made.ok) throw new Error(made.error);
  if (!made.value) throw new Error("the ask was parked but no approval came back");
  return { kind: "parked", approval: made.value };
}

/** House actions that only read; an unknown voice asking one of these parks nothing. */
const READ_ONLY_HOUSE_ACTIONS: ReadonlySet<string> = new Set(["find", "history", "invalid"]);

/** The robot turn's own call: an unrecognized or claimed speaker proposed a home-control change. Parks the one limited ask on the owner's screen.
 * Never throws (the refusal the speaker hears does not depend on it) and returns only the outcome code. */
export async function parkAskForRobotTurn(input: { actor: { id: string; displayName: string }; deviceId: string | null | undefined; basis: string | null | undefined; action: string }): Promise<SocialAskOutcome["kind"] | "skipped"> {
  if (!input.deviceId || READ_ONLY_HOUSE_ACTIONS.has(input.action)) return "skipped";
  try {
    const device = db.select({ name: devices.name, area: devices.area }).from(devices).where(eq(devices.id, input.deviceId)).get();
    const where = device?.area ?? device?.name;
    const out = await parkSocialAsk({
      actor: input.actor,
      deviceId: input.deviceId,
      robotName: where ? `the ${where.toLowerCase()} robot` : "a robot",
      actionKind: `house.${input.action}`,
      actionLabel: `${input.action.charAt(0).toUpperCase()}${input.action.slice(1).replaceAll("_", " ")} something at home`,
      evidence: input.basis === "claimed" ? "claimed" : "unrecognized",
    });
    return out.kind;
  } catch {
    return "skipped";
  }
}
