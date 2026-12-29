import { i18n } from "@lingui/core";
import type { List as ListRecord } from "@maipai/spec/gen/ts/list.js";

type Item = ListRecord["items"][number];
export type Aisle = NonNullable<Item["aisle"]>;

/** Store sections in the order a shop is usually walked. */
export const AISLES: Aisle[] = ["produce", "bakery", "meat_seafood", "dairy_eggs", "frozen", "pantry", "snacks", "drinks", "household", "personal_care", "baby", "pets", "other"];

export function aisleLabel(aisle: Aisle): string {
  switch (aisle) {
    case "produce": return i18n._({ id: "Fruit and vegetables", message: "Fruit and vegetables" });
    case "bakery": return i18n._({ id: "Bakery", message: "Bakery" });
    case "meat_seafood": return i18n._({ id: "Meat and fish", message: "Meat and fish" });
    case "dairy_eggs": return i18n._({ id: "Dairy and eggs", message: "Dairy and eggs" });
    case "frozen": return i18n._({ id: "Frozen", message: "Frozen" });
    case "pantry": return i18n._({ id: "Pantry", message: "Pantry" });
    case "snacks": return i18n._({ id: "Snacks", message: "Snacks" });
    case "drinks": return i18n._({ id: "Drinks", message: "Drinks" });
    case "household": return i18n._({ id: "Household", message: "Household" });
    case "personal_care": return i18n._({ id: "Personal care", message: "Personal care" });
    case "baby": return i18n._({ id: "Baby", message: "Baby" });
    case "pets": return i18n._({ id: "Pets", message: "Pets" });
    case "other": return i18n._({ id: "Other", message: "Other" });
  }
}

/** Open items in store order: not yet sorted first, with no heading, then one group per section that has something. */
export function byAisle(items: Item[]): { aisle: Aisle | null; items: Item[] }[] {
  const groups: { aisle: Aisle | null; items: Item[] }[] = [null, ...AISLES].map((aisle) => ({ aisle, items: items.filter((item) => (item.aisle ?? null) === aisle) }));
  return groups.filter((group) => group.items.length > 0);
}
