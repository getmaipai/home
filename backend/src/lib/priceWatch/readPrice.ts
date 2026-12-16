// PRICEWATCH-01: the price a shop page states about itself, read from its machine-readable marks (schema.org JSON-LD, Open Graph
// product tags, microdata), never guessed from the visible text. A page that states none has no price here.

export interface StatedPrice {
  price: number;
  currency: string | null;
}

/** "1,299.00", "1299,00" and 1299 are the same number; anything else is not a price. */
export function parseAmount(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) && raw > 0 ? raw : null;
  if (typeof raw !== "string") return null;
  const text = raw.trim().replace(/^[$€£]\s*/, "");
  if (!/^\d{1,3}([.,]\d{3})*([.,]\d{1,2})?$|^\d+([.,]\d{1,2})?$/.test(text)) return null;
  const decimals = /[.,](\d{1,2})$/.exec(text);
  const whole = (decimals ? text.slice(0, decimals.index) : text).replace(/[.,]/g, "");
  const value = Number(decimals ? `${whole}.${decimals[1]}` : whole);
  return value > 0 ? value : null;
}

const currencyOf = (raw: unknown): string | null => (typeof raw === "string" && /^[A-Za-z]{3}$/.test(raw) ? raw.toUpperCase() : null);

function offersIn(node: unknown, depth = 0): StatedPrice[] {
  if (depth > 6 || node === null || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap((item) => offersIn(item, depth + 1));
  const record = node as Record<string, unknown>;
  const price = String(record["@type"] ?? "").includes("Offer") ? parseAmount(record.price ?? record.lowPrice) : null;
  if (price !== null) return [{ price, currency: currencyOf(record.priceCurrency) }];
  return offersIn(record.offers, depth + 1).concat(offersIn(record["@graph"], depth + 1));
}

/** The content of the first `<meta>` or `itemprop` tag whose attribute `name` is `value`. */
function metaContent(html: string, name: string, value: string): string | null {
  for (const tag of html.match(/<[a-z]+\b[^>]*>/gi) ?? []) {
    if (!new RegExp(`\\b${name}=["']${value}["']`, "i").test(tag)) continue;
    const content = /\bcontent=["']([^"']*)["']/i.exec(tag);
    if (content) return content[1]!;
  }
  return null;
}

export function readPrice(html: string): StatedPrice | null {
  for (const block of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const found = offersIn(JSON.parse(block[1]!))[0];
      if (found) return found;
    } catch {
      continue;
    }
  }
  for (const [name, priceKey, currencyKey] of [["property", "product:price:amount", "product:price:currency"], ["itemprop", "price", "priceCurrency"]] as const) {
    const price = parseAmount(metaContent(html, name, priceKey));
    if (price !== null) return { price, currency: currencyOf(metaContent(html, name, currencyKey)) };
  }
  return null;
}
