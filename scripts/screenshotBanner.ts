#!/usr/bin/env bun
// README hero: the "turn on what you use" card from the published Home landing page, light and dark.
// Run: bun run scripts/screenshotBanner.ts [url] [outDir]
import { chromium } from "playwright";
import { join } from "node:path";
const url = process.argv[2] ?? "https://getmaipai.github.io/home/";
const out = process.argv[3] ?? join(import.meta.dir, "..", "docs", "site-fumadocs", "public", "screens");
const browser = await chromium.launch();
try {
  for (const scheme of ["light", "dark"] as const) {
    const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, deviceScaleFactor: 2, colorScheme: scheme });
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: "networkidle" });
    await page.screenshot({ path: join(out, `banner-${scheme}.png`), clip: { x: 700, y: 165, width: 616, height: 600 } });
    await ctx.close();
  }
} finally { await browser.close(); }
