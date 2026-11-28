import data from '../../features.json';
import shots from '../../screenshots.json';

type Area = (typeof data.areas)[number];
const areas = data.areas as Area[];

export function Icon({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden dangerouslySetInnerHTML={{ __html: d }} />
  );
}

// Inline status badge: Shipped, Planned, Preview, or Built on Stack.
export function Status({ kind }: { kind: 'Shipped' | 'Planned' | 'Preview' | 'Built on Stack' }) {
  return <span className={`ft-badge ft-${kind.toLowerCase().replace(/ /g, '-')}`}>{kind}</span>;
}

// Cards linking to feature pages. No slugs means every feature (the index).
export function FeatureCards({ slugs }: { slugs?: string[] }) {
  const list = slugs ? slugs.map((s) => areas.find((a) => a.slug === s)!).filter(Boolean) : areas;
  return (
    <div className="ft-cards not-prose">
      {list.map((a) => (
        <a key={a.slug} className="ft-card" href={`/docs/features/${a.slug}`}>
          <span className="ft-ico"><Icon d={a.icon} /></span>
          <b>{a.name}</b>
          <p>{a.card}</p>
          <em>Read about {a.name} &rarr;</em>
        </a>
      ))}
    </div>
  );
}

export function DocCards({ items }: { items: { title: string; text: string; href: string }[] }) {
  return (
    <div className="ft-cards not-prose">
      {items.map((i) => (
        <a key={i.href} className="ft-card" href={i.href}>
          <b>{i.title}</b>
          <p>{i.text}</p>
          <em>{i.href.replace('/docs/', 'docs/')} &rarr;</em>
        </a>
      ))}
    </div>
  );
}

type Visual = { kind: 'screen' | 'illustration'; id?: string; alt: string };

// Real screen from the seeded demo household when one exists, otherwise a drawn
// illustration, labeled as one.
export function Visual({ visual, icon, items, area }: { visual: Visual; icon: string; items: string[]; area: string }) {
  const s = visual.kind === 'screen' && visual.id ? (shots as Record<string, { file: string }>)[visual.id] : undefined;
  if (s) {
    return (
      <figure className="ft-visual">
        <img src={`/screens/${s.file}`} alt={visual.alt} />
        <figcaption>{visual.alt}</figcaption>
      </figure>
    );
  }
  return (
    <figure className="ft-visual ft-illus" aria-label={visual.alt}>
      <div className="ft-bar"><i /><i /><i /></div>
      <div className="ft-illus-body">
        <span className="ft-ico big"><Icon d={icon} /></span>
        <b>{area}</b>
        <ul>{items.map((t) => <li key={t}>{t}</li>)}</ul>
      </div>
      <figcaption>Illustration. A real screen replaces it when the feature has one.</figcaption>
    </figure>
  );
}

export function FeatureHero(p: {
  area: string; before: string; hl: string; after: string; lead: string;
  guideHref: string; startHref: string; icon: string; visual: Visual; items: string[];
}) {
  return (
    <section className="ft-hero not-prose">
      <div>
        <nav className="ft-crumb" aria-label="Breadcrumb"><a href="/docs/features">Features</a> / {p.area}</nav>
        <h2 className="ft-h1">{p.before}<span className="ft-hl">{p.hl}</span>{p.after}</h2>
        <p className="ft-lead">{p.lead}</p>
        <div className="ft-cta">
          <a className="ft-btn pri" href={p.guideHref}>Read the {p.area} guide</a>
          <a className="ft-btn" href={p.startHref}>Get started</a>
        </div>
      </div>
      <Visual visual={p.visual} icon={p.icon} items={p.items} area={p.area} />
    </section>
  );
}
