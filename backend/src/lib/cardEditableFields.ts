export type CardEditableField = { key: string; type: "string" | "number"; value: string | number };

/** Plain values a person may change on a card, in key order. */
export function cardEditableFields(args: Record<string, unknown>): CardEditableField[] {
  const fields: CardEditableField[] = [];
  for (const [key, value] of Object.entries(args)) {
    // Never a key that names who or what is acted on.
    if (key === "action" || key === "to" || /(^|_)(id|ids|person|people|recipient|target|device|entity|path|url|package)($|_)|(Id|Ids)$/.test(key)) continue;
    if (typeof value === "string") {
      if (value.trim() !== "") fields.push({ key, type: "string", value });
    } else if (typeof value === "number" && Number.isFinite(value)) {
      fields.push({ key, type: "number", value });
    }
  }
  return fields;
}