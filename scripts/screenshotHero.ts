#!/usr/bin/env bun
// README hero: the real Home front page and Media page from the seeded dev hub, light and dark, 1360x900.
// Run: bun run scripts/screenshotHero.ts <homeUrl> <secret> [outDir]   (start the hub with `bash scripts/dev.sh start --own`)
import { chromium } from "playwright";
import { join } from "node:path";
const [url, secret] = [process.argv[2], process.argv[3]];
if (!url || !secret) { console.error("usage: screenshotHero.ts <homeUrl> <secret> [outDir]"); process.exit(1); }
const out = process.argv[4] ?? join(import.meta.dir, "..", "docs", "site-fumadocs", "public", "screens");
const browser = await chromium.launch();
try {
  for (const scheme of ["light", "dark"] as const) {
    const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, deviceScaleFactor: 2, colorScheme: scheme });
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: "networkidle" });
    await page.getByText("Sage", { exact: true }).first().click(); // pick the person first, then the secret
    await page.locator("input[type=password], input[type=text]").first().fill(secret);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(2500);
    await page.screenshot({ path: join(out, `home-${scheme}.png`) });
    await page.goto(new URL("/media", url).toString(), { waitUntil: "networkidle" });
    await page.waitForTimeout(2500);
    await page.screenshot({ path: join(out, `media-${scheme}.png`) });
    await ctx.close();
  }
} finally { await browser.close(); }
