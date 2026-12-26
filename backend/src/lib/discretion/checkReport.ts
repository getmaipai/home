// Exits non-zero unless the accuracy report exists, covers all five verdict classes, and records that the bar was met.
import { readFileSync } from "node:fs";

const path = process.argv[2];
if (!path) { console.error("usage: bun run checkReport.ts <report.md>"); process.exit(2); }
let text = "";
try { text = readFileSync(path, "utf8"); } catch { console.error(`No accuracy report at ${path}. Run scripts/discretion-live.ts first.`); process.exit(1); }
for (const c of ["say", "ask_private", "hold", "decline", "never_say"]) {
  if (!new RegExp(`^\\| ${c} \\| [1-9]`, "m").test(text)) { console.error(`The report has no row for the ${c} class.`); process.exit(1); }
}
if (!/^BAR MET: yes$/m.test(text)) { console.error("The report says the bar was not met."); process.exit(1); }
console.log("accuracy report ok");
