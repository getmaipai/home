// Generates the Integrations pages (one per integration plus the docs index) from integrations.json.
// Run: bun scripts/gen-integrations.ts   (add --check to fail on drift)
// Validates the shape in integrations.schema.json plus the house rules (no em dashes, no emoji, no
// exclamation points, docs links that exist, a Shipped item needs evidence, Planned never says it works).
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

type Status = 'Shipped' | 'Preview' | 'Planned';
type Item = {
  slug: string; name: string; category: string; icon: string; card: string;
  headline: { before: string; hl: string; after: string }; lead: string;
  status: Status; statusNote: string; does: string[];
  need: { account: string; token: string; who: string };
  sends: { leavesHome: boolean; where: string; what: string; when: string };
  docs: { title: string; href: string }[]; guide: string; related: string[]; evidence: string;
};
type Data = { checkedOn: string; categories: { id: string; name: string }[]; integrations: Item[] };

const root = new URL('..', import.meta.url).pathname;
const data: Data = JSON.parse(readFileSync(join(root, 'integrations.json'), 'utf8'));
const features: { areas: { slug: string }[] } = JSON.parse(readFileSync(join(root, 'features.json'), 'utf8'));
const outDir = join(root, 'content/docs/integrations');
const check = process.argv.includes('--check');

const errors: string[] = [];
const err = (m: string) => errors.push(m);
const docExists = (p: string) => {
  const base = join(root, 'content/docs', p);
  return existsSync(base + '.mdx') || existsSync(join(base, 'index.mdx'));
};
const BAD = /\u2014|[\u{1F300}-\u{1FAFF}☀-➿]|!|\b(seamless|seamlessly|robust|leverage|empower|streamline|game-changer|delve)\b/iu;
const text = (where: string, s: string) => { if (BAD.test(s)) err(`${where}: banned character or word in "${s}"`); };

const cats = new Set(data.categories.map((c) => c.id));
const areaSlugs = new Set(features.areas.map((a) => a.slug));
const seen = new Set<string>();
for (const i of data.integrations) {
  if (seen.has(i.slug)) err(`duplicate slug ${i.slug}`);
  seen.add(i.slug);
  if (!cats.has(i.category)) err(`${i.slug}: unknown category ${i.category}`);
  for (const [k, s] of Object.entries({ name: i.name, card: i.card, lead: i.lead, statusNote: i.statusNote, b: i.headline.before, h: i.headline.hl, a: i.headline.after,
    account: i.need.account, token: i.need.token, who: i.need.who, where: i.sends.where, what: i.sends.what, when: i.sends.when })) text(`${i.slug}/${k}`, s);
  for (const d of i.does) { text(`${i.slug}/does`, d); if (d.length > 110) err(`${i.slug}: line over 110 characters: ${d}`); }
  if (i.card.length > 90) err(`${i.slug}: card over 90 characters`);
  if (!i.evidence.trim()) err(`${i.slug}: no evidence`);
  if (!docExists(i.guide)) err(`${i.slug}: guide ${i.guide} does not exist`);
  for (const d of i.docs) { text(`${i.slug}/docs`, d.title); if (!docExists(d.href)) err(`${i.slug}: docs ${d.href} does not exist`); }
  for (const r of i.related) if (!areaSlugs.has(r)) err(`${i.slug}: related feature ${r} does not exist`);
  if (i.status === 'Planned' && /\bworks today\b/i.test(i.statusNote + i.lead)) err(`${i.slug}: Planned item says it works`);
}
if (errors.length) { console.error(errors.join('\n')); process.exit(1); }

const q = (s: string) => JSON.stringify(s);
const link = (p: string) => `/docs/${p}`;
const PRIVACY = link('user/privacy-and-safety/what-never-leaves');
const AUDIT = link('admin/look-after-it/privacy-audit');
const AUTO = '{/* Generated from integrations.json by scripts/gen-integrations.ts. Edit the data, not this file. */}';
const catName = (id: string) => data.categories.find((c) => c.id === id)!.name;

function page(i: Item): string {
  const idx = data.integrations.findIndex((x) => x.slug === i.slug);
  const more = [1, 2, 3].map((n) => data.integrations[(idx + n) % data.integrations.length].slug);
  const leaves = i.sends.leavesHome ? 'This one leaves your home network.' : 'This one stays inside your home.';
  return `---
title: ${i.name}
description: ${i.card}
type: reference
audience: developer
---

${AUTO}

<IntegrationHero
  name={${q(i.name)}}
  category={${q(catName(i.category))}}
  before={${q(i.headline.before)}}
  hl={${q(i.headline.hl)}}
  after={${q(i.headline.after)}}
  lead={${q(i.lead)}}
  status={${q(i.status)}}
  guideHref={${q(link(i.guide))}}
  icon={${q(i.icon)}}
  items={${JSON.stringify(i.does.slice(0, 3).map((d) => d.replace(/\.$/, '')))}}
/>

## What it does

${i.does.map((d) => `- ${d}`).join('\n')}

## What you need

- **Account:** ${i.need.account}
- **Token or key:** ${i.need.token}
- **Who switches it on:** ${i.need.who}

## What it sends out

${leaves}

- **Where to:** ${i.sends.where}
- **What:** ${i.sends.what}
- **When:** ${i.sends.when}

Every outside connection is listed on the [Privacy page](${PRIVACY}). An admin can see the live list in the [privacy audit](${AUDIT}).

## Status

<Status kind="${i.status}" /> ${i.statusNote}

## Docs

<DocCards items={[
${i.docs.map((d) => `  { title: ${q(d.title)}, text: ${q('Step by step.')}, href: ${q(link(d.href))} },`).join('\n')}
]} />

## More integrations

<IntegrationCards slugs={${JSON.stringify(more)}} />
`;
}

const files = new Map<string, string>();
data.integrations.forEach((i) => files.set(`${i.slug}.mdx`, page(i)));
const live = data.integrations.filter((i) => i.status !== 'Planned').length;
files.set('index.mdx', `---
title: Integrations
description: What MaiPai Home works with, and what each one needs and sends out.
type: reference
audience: developer
---

${AUTO}

Home works with ${live} things today. Each page says what you need, who switches it on and what leaves your home. Browse them with filters on the [Integrations page](/integrations).

<IntegrationCards />
`);
files.set('meta.json', JSON.stringify({ title: 'Integrations', pages: ['index', ...data.integrations.map((i) => i.slug)] }, null, 2) + '\n');

let drift = 0;
mkdirSync(outDir, { recursive: true });
for (const [name, body] of files) {
  const p = join(outDir, name);
  if (check) { if (!existsSync(p) || readFileSync(p, 'utf8') !== body) { console.error(`stale: ${name}`); drift++; } continue; }
  writeFileSync(p, body);
}
if (!check) for (const f of readdirSync(outDir)) if (f.endsWith('.mdx') && !files.has(f)) unlinkSync(join(outDir, f));
if (drift) process.exit(1);
console.log(`${check ? 'Checked' : 'Wrote'} ${data.integrations.length} integration pages and the index.`);
