// SENSITIVE-02: the guard at outbound seams. A checksum, never a decision about a search or a tool (RULES.md rule 1).
// Text that carries a payment card, bank account or ID number is held behind an approval naming the kind (never the value);
// on a tainted turn (untrusted content in context) it is refused. Only model-proposed text passes here, never a person's own typing.
import { findSensitive, sensitiveLabel, type SensitiveFinding } from "@/lib/redactPii";

export type SensitiveGuardVerdict =
  | { decision: "pass" }
  | { decision: "ask"; kinds: SensitiveFinding[]; line: string }
  | { decision: "never"; kinds: SensitiveFinding[]; line: string };

export const SENSITIVE_REFUSED_REASON = "sensitive_data";

function describe(kinds: readonly SensitiveFinding[]): string {
  return kinds.map((k) => (k.count > 1 ? `${k.count} × ${sensitiveLabel(k.kind)}` : sensitiveLabel(k.kind))).join(", ");
}

export function guardOutboundText(i: { text: string; tainted: boolean }): SensitiveGuardVerdict {
  const kinds = findSensitive(i.text);
  if (kinds.length === 0) return { decision: "pass" };
  const what = describe(kinds);
  if (i.tainted) return { decision: "never", kinds, line: `I did not send this: it carries ${what}, and this chat has outside content in it.` };
  return { decision: "ask", kinds, line: `This carries ${what}.` };
}

/** The text a held Telegram or gateway message becomes: the kind, never the value. */
export function heldNotice(kinds: readonly SensitiveFinding[]): string {
  return `A message for you was held because it carries ${describe(kinds)}. Open Home to read it.`;
}
