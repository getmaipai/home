export type WatchSentence = { source: "mail" | "calendar"; about: string; from: string | null };

const OPENERS = ["tell me if", "tell me when", "let me know if", "let me know when"] as const;

const MAIL_FORM = /^(?<from>.+?)\s+emails about\s+(?<about>.+)$/i;
const CALENDAR_FORM = /^anything is added to the calendar about\s+(?<about>.+)$/i;

function stripTrailingPeriod(text: string): string {
  return text.endsWith(".") ? text.slice(0, -1).trimEnd() : text;
}

export function parseWatchSentence(text: string): WatchSentence | null {
  const body = text.trim();
  if (body.length === 0) return null;

  const lower = body.toLowerCase();
  let rest = "";
  let matched = false;
  for (const opener of OPENERS) {
    if (lower.startsWith(opener)) {
      rest = body.slice(opener.length).trim();
      matched = true;
      break;
    }
  }
  if (!matched) return null;

  const cleaned = stripTrailingPeriod(rest);
  if (cleaned.length === 0) return null;

  const calendar = CALENDAR_FORM.exec(cleaned);
  if (calendar?.groups) {
    const about = calendar.groups["about"]?.trim();
    if (about) return { source: "calendar", about, from: null };
  }

  const mail = MAIL_FORM.exec(cleaned);
  if (mail?.groups) {
    const from = mail.groups["from"]?.trim();
    const about = mail.groups["about"]?.trim();
    if (from && about) return { source: "mail", about, from };
  }

  return null;
}
const WALK_IN_FORM = /^(?:some(?:one|body)|any(?:one|body))\s+(?:walks|comes|gets)\s+in(?:to the (?:house|room))?$|^(?:some(?:one|body)|any(?:one|body))\s+(?:arrives|walks through the door)$/i;

/** "Tell me when someone walks in": a watch on the cameras, not on mail or a calendar. */
export function isWalkInSentence(text: string): boolean {
  const body = stripTrailingPeriod(text.trim());
  const opener = OPENERS.find((one) => body.toLowerCase().startsWith(one));
  return opener !== undefined && WALK_IN_FORM.test(body.slice(opener.length).trim());
}
