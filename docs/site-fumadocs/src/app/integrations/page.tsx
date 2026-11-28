import Link from 'next/link';
import { getStars } from '@/kit/stars';
import { Footer, Kit, Nav } from '@/kit/blocks';
import { IntegrationDirectory } from '@/components/integration-directory';
import { site } from '@/lib/site';
import data from '../../../integrations.json';

export const metadata = { title: 'Integrations: MaiPai Home', description: 'What MaiPai Home works with, what each one needs and what it sends out.' };

export default async function Page() {
  const stars = await getStars(site.repo.user, site.repo.repo);
  const live = data.integrations.filter((i) => i.status !== 'Planned').length;
  const planned = data.integrations.length - live;
  return (
    <Kit product="home">
      <Nav site={site} stars={stars} />
      <div className="herobg">
        <div className="wrap pagehead">
          <div className="eyebrow">Integrations</div>
          <h1 style={{ maxWidth: 'none' }}>Works with <span className="hl">{live}</span> things.</h1>
          <p className="lead">
            Pick one to see what it does, what you need, who switches it on and what it sends out.
            {planned > 0 ? ` ${planned} more ${planned === 1 ? 'is' : 'are'} planned.` : ''}{' '}
            Everything that leaves your home is listed on the <Link href="/docs/user/privacy-and-safety/what-never-leaves">Privacy page</Link>.
          </p>
        </div>
      </div>
      <section style={{ paddingTop: 24 }}>
        <div className="wrap"><IntegrationDirectory /></div>
      </section>
      <Footer site={site} />
    </Kit>
  );
}
