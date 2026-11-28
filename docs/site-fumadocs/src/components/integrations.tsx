import data from '../../integrations.json';
import { Icon, Status, Visual } from './features';

type Item = (typeof data.integrations)[number];
type Kind = 'Shipped' | 'Preview' | 'Planned';
const items = data.integrations as Item[];

// Cards linking to integration pages. No slugs means every integration (the docs index).
export function IntegrationCards({ slugs }: { slugs?: string[] }) {
  const list = slugs ? slugs.map((s) => items.find((i) => i.slug === s)!).filter(Boolean) : items;
  return (
    <div className="ft-cards not-prose">
      {list.map((i) => (
        <a key={i.slug} className="ft-card" href={`/docs/integrations/${i.slug}`}>
          <span className="ft-ico"><Icon d={i.icon} /></span>
          <b>{i.name}<Status kind={i.status as Kind} /></b>
          <p>{i.card}</p>
          <em>Read about {i.name} &rarr;</em>
        </a>
      ))}
    </div>
  );
}

// Hero for one integration page. Same anatomy as a feature page, with the category in the crumb.
export function IntegrationHero(p: {
  name: string; category: string; before: string; hl: string; after: string; lead: string;
  status: Kind; guideHref: string; icon: string; items: string[];
}) {
  return (
    <section className="ft-hero not-prose">
      <div>
        <nav className="ft-crumb" aria-label="Breadcrumb"><a href="/integrations">Integrations</a> / {p.category} / {p.name}</nav>
        <h2 className="ft-h1">{p.before}<span className="ft-hl">{p.hl}</span>{p.after}</h2>
        <p className="ft-lead">{p.lead}</p>
        <div className="ft-cta">
          <a className="ft-btn pri" href={p.guideHref}>Read the guide</a>
          <a className="ft-btn" href="/integrations">All integrations</a>
        </div>
      </div>
      <Visual visual={{ kind: 'illustration', alt: `Drawn illustration of ${p.name}` }} icon={p.icon} items={p.items} area={p.name} />
    </section>
  );
}
