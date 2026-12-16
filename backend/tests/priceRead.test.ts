import { expect, test } from "bun:test";
import { parseAmount, readPrice } from "@/lib/priceWatch/readPrice";

test("JSON-LD offers, Open Graph and microdata are read; visible text never is", () => {
  const ld = `<script type="application/ld+json">{"@graph":[{"@type":"Product","offers":{"@type":"Offer","price":"1,299.00","priceCurrency":"usd"}}]}</script>`;
  expect(readPrice(ld)).toEqual({ price: 1299, currency: "USD" });
  expect(readPrice(`<meta property="product:price:amount" content="19,95"><meta property="product:price:currency" content="EUR">`)).toEqual({ price: 19.95, currency: "EUR" });
  expect(readPrice(`<span itemprop="price" content="7">`)).toEqual({ price: 7, currency: null });
  expect(readPrice("<p>Only $5 today!</p>")).toBeNull();
  expect(readPrice(`<script type="application/ld+json">{broken</script>`)).toBeNull();
});

test("an amount is a plain positive number", () => {
  expect(parseAmount("$1,299")).toBe(1299);
  for (const bad of ["free", "0", "-4", "12.345,6,7", null]) expect(parseAmount(bad)).toBeNull();
});
