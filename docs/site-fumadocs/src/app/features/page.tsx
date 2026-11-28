import { getStars } from '@/kit/stars';
import { AreaCards, Footer, Kit, Nav } from '@/kit/blocks';
import { areas, featuresBase, site } from '@/lib/site';

export const metadata = { title: 'Features: MaiPai Home', description: 'Every feature area in MaiPai Home.' };

export default async function Page() {
  const stars = await getStars(site.repo.user, site.repo.repo);
  return (
    <Kit product="home">
      <Nav site={site} stars={stars} />
      <div className="herobg">
        <div className="wrap pagehead">
          <div className="eyebrow">Features</div>
          <h1 style={{ maxWidth: 'none' }}>What MaiPai Home <span className="hl">does</span>.</h1>
          <p className="lead">Pick a feature to see what you can do with it and where to read more.</p>
        </div>
      </div>
      <section style={{ paddingTop: 24 }}>
        <div className="wrap"><AreaCards areas={areas} base={featuresBase} product="home" /></div>
      </section>
      <Footer site={site} />
    </Kit>
  );
}
