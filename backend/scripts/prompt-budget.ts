// PROMPT-BUDGET-01: prints, for eight representative turns, the assembled prompt by block with token estimates and totals.
// Usage: cd backend && bun scripts/prompt-budget.ts [scenario-id ...]
import { SCENARIOS, measureScenario } from "../src/lib/turnMachine/promptBudget";

const wanted = new Set(process.argv.slice(2));
const rows = SCENARIOS.filter((s) => wanted.size === 0 || wanted.has(s.id)).map((s) => ({ s, row: measureScenario(s) }));
for (const { s, row } of rows) {
  console.log(`\n## ${s.id}: ${s.label}  (total ~${row.total} tokens, estimate chars/4)`);
  for (const b of row.blocks) console.log(`  ${String(b.tokens).padStart(5)}  ${b.zone.padEnd(6)} ${b.id}`);
  if (row.dropped.length) console.log(`  not sent: ${row.dropped.join(", ")}`);
}
console.log("\n| turn | before (every block) | after |\n|---|---|---|");
for (const { s, row } of rows) console.log(`| ${s.id} | ${row.before} | ${row.total} |`);
