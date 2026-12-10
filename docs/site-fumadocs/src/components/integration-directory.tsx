'use client';
import Link from 'next/link';
import { useState } from 'react';
import { Icon } from '@maipai/docs-kit';
import data from '../../integrations.json';

type Item = (typeof data.integrations)[number];
const badge = (s: string) => (s === 'Shipped' ? 'badge b-ok' : s === 'Preview' ? 'badge b-stack' : 'badge');

// The directory: category filter plus one card per integration. Without scripts every card still shows.
export function IntegrationDirectory() {
  const [cat, setCat] = useState('all');
  const list = (data.integrations as Item[]).filter((i) => cat === 'all' || i.category === cat);
  const tabs = [{ id: 'all', name: 'All' }, ...data.categories];
  return (
    <>
      <div className="pills" role="group" aria-label="Filter by category" style={{ justifyContent: 'flex-start', marginBottom: 20 }}>
        {tabs.map((t) => (
          <button key={t.id} type="button" className={`btn${cat === t.id ? ' pri' : ''}`} aria-pressed={cat === t.id} onClick={() => setCat(t.id)}>
            {t.name}
          </button>
        ))}
      </div>
      <p className="sub" aria-live="polite" style={{ margin: '0 0 14px' }}>Showing {list.length} of {data.integrations.length}.</p>
      <div className="cards">
        {list.map((i) => (
          <Link className="card" href={`/docs/integrations/${i.slug}`} key={i.slug}>
            <Icon paths={i.icon} />
            <b>{i.name} <span className={badge(i.status)} style={{ marginLeft: 6 }}>{i.status}</span></b>
            <p>{i.card}</p>
            <em>Read about {i.name} &rarr;</em>
          </Link>
        ))}
      </div>
    </>
  );
}
