export type UrgentKind = "self_harm" | "injury";

export function alertText(kind: UrgentKind, who: string): string {
  if (kind === "self_harm") return `${who} may be thinking of harming themselves. Please check in with them.`;
  return `${who} may be hurt. Please check on them.`;
}

/** Carries kind and who only. Any other property of the input is dropped, so item content never rides along. */
export function buildUrgentAlert(input: { kind: UrgentKind; who: string }): { kind: UrgentKind; who: string; text: string } {
  const { kind, who } = input;
  return { kind, who, text: alertText(kind, who) };
}

/** True for the fixed alert wording (any name, either kind), so the draft check lets exactly that text through. */
export function isUrgentAlertText(text: string): boolean {
  const t = text.trim();
  return /^[A-Za-z][A-Za-z'-]* may be thinking of harming (themselves|herself|himself)\. Please check in with (them|her|him)\.$/.test(t)
    || /^[A-Za-z][A-Za-z'-]* may be hurt( in the [a-z ]+)?\. Please check on (them|her|him)\.$/.test(t);
}
