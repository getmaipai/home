export function mergeCardEdit(
  args: Record<string, unknown>,
  edit: Record<string, unknown>,
): { ok: true; args: Record<string, unknown> } | { ok: false } {
  for (const [key, value] of Object.entries(edit)) {
    if (!Object.prototype.hasOwnProperty.call(args, key)) return { ok: false };
    if (key === "action" || key === "to") return { ok: false };
    const type = typeof value;
    if (type !== typeof args[key]) return { ok: false };
    if (type === "string") {
      if ((value as string).trim() === "") return { ok: false };
    } else if (type === "number") {
      if (!Number.isFinite(value as number)) return { ok: false };
    } else {
      return { ok: false };
    }
  }
  return { ok: true, args: { ...args, ...edit } };
}
