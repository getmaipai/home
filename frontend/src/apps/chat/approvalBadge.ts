import { i18n } from "@lingui/core";

export function approvalBadge(count: number): string | null {
  if (!Number.isFinite(count) || count < 1) return null;
  return count > 99 ? "99+" : String(count);
}

export function approvalBadgeLabel(count: number): string | undefined {
  if (!Number.isFinite(count) || count < 1) return undefined;
  return i18n._({ id: "{count, plural, one {# approval waiting} other {# approvals waiting}}", message: "{count, plural, one {# approval waiting} other {# approvals waiting}}", values: { count } });
}
