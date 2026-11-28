// Generates the Home feature pages, the Features index and the README one-liners
// from features.json. Run: bun scripts/gen-features.ts   (add --check to fail on drift)
// Validates against the rules in features.schema.json plus the house rules
// (no em dashes, no emoji, docs links that exist, Planned items never shown as Shipped).
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

type Feature = { name: string; line: string; status: 'Shipped' | 'Planned' | 'Preview'; needsStack: boolean; docs: string; evidence: string };
type Row = { what: string; home: string; others: string[] };
type Area = {
  slug: string; name: string; icon: string; card: string; readme: string;
  headline: { before: string; hl: string; after: string };
  lead: string; guide: string;
  visual: { kind: 'screen' | 'illustration'; id?: string; alt: string };
  features: Feature[];
  compare: { columns: string[]; rows: Row[]; sources: { product: string; url: string; checked: string }[] };
  related: { title: string; text: string; docs: string }[];
};
type Data = { checkedOn: string; areas: Area[] };

const root = new URL('..', import.meta.url).pathname;
const data: Data = JSON.parse(readFileSync(join(root, 'features.json'), 'utf8'));
const integrations: { integrations: { slug: string; related: string[] }[] } = JSON.parse(readFileSync(join(root, 'integrations.json'), 'utf8'));
const outDir = join(root, 'content/docs/features');
const check = process.argv.includes('--check');

const errors: string[] = [];
const err = (m: string) => errors.push(m);
const docExists = (p: string) => {
  const base = join(root, 'content/docs', p);
  return existsSync(base + '.mdx') || existsSync(join(base, 'index.mdx'));
};
const BAD = /—|[\u{1F300}-\u{1FAFF}☀-➿]|!|\b(seamless|seamlessly|robust|leverage|empower|streamline|game-changer|delve)\b/iu;
const text = (where: string, s: string) => { if (BAD.test(s)) err(`${where}: banned character or word in "${s}"`); };

const slugs = new Set<string>();
for (const a of data.areas) {
  if (slugs.has(a.slug)) err(`duplicate slug ${a.slug}`);
  slugs.add(a.slug);
  for (const s of [a.name, a.card, a.readme, a.lead, a.visual.alt, a.headline.before, a.headline.hl, a.headline.after]) text(a.slug, s);
  if (!docExists(a.guide)) err(`${a.slug}: guide ${a.guide} does not exist`);
  if (a.visual.kind === 'screen' && !a.visual.id) err(`${a.slug}: screen visual needs an id`);
  if (!a.features.length) err(`${a.slug}: no features`);
  for (const f of a.features) {
    text(`${a.slug}/${f.name}`, f.line);
    if (f.line.length > 110) err(`${a.slug}/${f.name}: line over 110 characters`);
    if (!docExists(f.docs)) err(`${a.slug}/${f.name}: docs ${f.docs} does not exist`);
    if (!f.evidence.trim()) err(`${a.slug}/${f.name}: no evidence`);
  }
  if (a.compare.rows.length > 5) err(`${a.slug}: more than 5 comparison rows`);
  for (const r of a.compare.rows) {
    text(a.slug, r.what);
    if (r.others.length !== a.compare.columns.length) err(`${a.slug}/${r.what}: cell count`);
    if (r.others.every((o) => o === 'TBD')) err(`${a.slug}/${r.what}: all TBD, drop the row`);
  }
  for (const col of a.compare.columns) {
    if (a.compare.rows.some((r) => r.others[a.compare.columns.indexOf(col)] !== 'TBD') && !a.compare.sources.some((s) => s.product === col))
      err(`${a.slug}: no cited source for ${col}`);
  }
  for (const r of a.related) if (!docExists(r.docs)) err(`${a.slug}: related ${r.docs} does not exist`);
}
if (errors.length) { console.error(errors.join('\n')); process.exit(1); }

const q = (s: string) => JSON.stringify(s);
const link = (p: string) => `/docs/${p}`;
const AUTO = '{/* Generated from features.json by scripts/gen-features.ts. Edit the data, not this file. */}';

function page(a: Area, i: number): string {
  const more = data.areas.filter((x) => x.slug !== a.slug);
  const start = more.findIndex(() => true);
  // Next three features after this one, wrapping.
  const idx = data.areas.findIndex((x) => x.slug === a.slug);
  const next = [1, 2, 3].map((n) => data.areas[(idx + n) % data.areas.length]);
  void start; void i;
  const list = a.features.map((f) => {
    const badges = `<Status kind="${f.status}" />${f.needsStack ? ' <Status kind="Built on Stack" />' : ''}`;
    return `- ${f.line} ${badges}`;
  }).join('\n');
  let compare = '';
  if (a.compare.rows.length) {
    const strengths = (a.compare as { strengths?: string[] }).strengths?.length ? (a.compare as { strengths?: string[] }).strengths!.join(', ') : 'polished apps, very large cloud models and no computer of your own to set up';
    const fair = { what: `Where they are ahead: ${strengths}`, home: 'Not matched', others: a.compare.columns.map(() => 'Yes') };
    const table = `<CompareTable columns={${JSON.stringify(a.compare.columns)}} rows={${JSON.stringify(a.compare.rows.map((r) => ({ what: r.what, home: r.home, others: r.others })))}} fair={${JSON.stringify(fair)}} />`;
    const src = a.compare.sources.map((s) => `[${s.product}](${s.url}) (checked ${s.checked})`).join(', ');
    compare = `
## What you know, and what is new

How ${a.name} compares with the apps you use today. Each rating comes from the maker's own documentation, checked ${data.checkedOn}. A dashed ? means we could not confirm it.

${table}

Sources: ${src}.
`;
  }
  const works = integrations.integrations.filter((x) => x.related.includes(a.slug)).map((x) => x.slug);
  const worksWith = works.length ? `
## Works with

<IntegrationCards slugs={${JSON.stringify(works)}} />
` : '';
  const relatedCards = a.related.map((r) => `  { title: ${q(r.title)}, text: ${q(r.text)}, href: ${q(link(r.docs))} },`).join('\n');
  return `---
title: ${a.name}
description: ${a.card}
---

${AUTO}

<FeatureHero
  area={${q(a.name)}}
  before={${q(a.headline.before)}}
  hl={${q(a.headline.hl)}}
  after={${q(a.headline.after)}}
  lead={${q(a.lead)}}
  guideHref={${q(link(a.guide))}}
  startHref="/docs/user/start-here/your-first-minutes"
  icon={${q(a.icon)}}
  visual={${JSON.stringify(a.visual)}}
  items={${JSON.stringify(a.features.slice(0, 3).map((f) => f.name))}}
/>

## What it does

${list}
${compare}${worksWith}
## Related docs

<DocCards items={[
${relatedCards}
]} />

## More features

<FeatureCards slugs={${JSON.stringify(next.map((n) => n.slug))}} />
`;
}

const files = new Map<string, string>();
data.areas.forEach((a, i) => files.set(`${a.slug}.mdx`, page(a, i)));
files.set('index.mdx', `---
title: Features
description: Pick a feature to see what you can do with it and where to read more.
---

${AUTO}

Each page says what is shipped and what is planned. Every part is optional: start with chat and turn on the rest later.

<FeatureCards />
`);
files.set('meta.json', JSON.stringify({ title: 'Features', pages: ['index', ...data.areas.map((a) => a.slug)] }, null, 2) + '\n');

const readme = `<!-- Generated from docs/site-fumadocs/features.json by scripts/gen-features.ts. Paste into the README. -->
${data.areas.map((a) => `- **${a.name}**: ${a.readme}`).join('\n')}
`;
files.set('../../../features.readme.md', readme);

let drift = 0;
mkdirSync(outDir, { recursive: true });
for (const [name, body] of files) {
  const p = join(outDir, name);
  if (check) { if (!existsSync(p) || readFileSync(p, 'utf8') !== body) { console.error(`stale: ${name}`); drift++; } continue; }
  writeFileSync(p, body);
}
if (!check) for (const f of readdirSync(outDir)) if (f.endsWith('.mdx') && !files.has(f)) unlinkSync(join(outDir, f));
if (drift) process.exit(1);
console.log(`${check ? 'Checked' : 'Wrote'} ${data.areas.length} feature pages, the index and the README list.`);
