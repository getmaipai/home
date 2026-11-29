import Link from 'next/link';
import { getStars } from '@/kit/stars';
import { AreaCards, Banner, Chips, FamiliarCards, Footer, Hero, InfoCards, Kit, Nav, Section, Sponsors, StackBand } from '@/kit/blocks';
import { withBase } from '@/kit/base';
import { areas, featuresBase, installCommand, site } from '@/lib/site';

export const metadata = { title: 'MaiPai Home: your own AI, at home', description: 'Private AI for one person or a whole household, on your own computer.' };

export default async function Page() {
  const stars = await getStars(site.repo.user, site.repo.repo);
  return (
    <Kit product="home">
      <Nav site={site} stars={stars} />
      <Banner>
        <b>New:</b> podcasts with transcripts, snips and skip rules. <Link href={`${featuresBase}/podcasts`}>Read about Podcasts</Link>
      </Banner>
      <Hero
        eyebrow="Private AI for one person or a whole household"
        title={<>Your own AI, at home. For just you or <span className="hl">everyone</span>.</>}
        lead="Start with just chat, or turn on everything: voice, pictures, video, music, podcasts and a robot friend. Use it just for you, or add profiles, ratings and child safety when others join. All private, on your own computer, and every part is optional."
        small="Open source, AGPL-3.0. Runs on macOS with Apple silicon."
        command={installCommand}
        ctas={<>
          <Link className="btn pri" href={site.getStartedHref}>Get started</Link>
          <Link className="btn" href={site.featuresHref}>See every feature</Link>
        </>}
        badges={<>
          <span className="badge b-ok">macOS, Apple silicon</span>
          <span className="badge b-stack">Built on MaiPai Stack</span>
        </>}
        switches={[
          { name: 'Chat', note: 'Always the starting point', on: true },
          { name: 'Voice', note: 'Talk and listen', on: true },
          { name: 'Pictures', note: 'Create and edit', on: false },
          { name: 'Video and films', note: 'Clips and whole films', on: false },
          { name: 'Music and podcasts', note: 'Library, songs, shows', on: true },
          { name: 'Family profiles', note: 'Child safety and passcodes', on: false },
        ]}
        caption="Illustration of the optional parts, not a real screen."
      />
      <div className="wrap" style={{ paddingBottom: 40 }}>
        <figure className="shot" style={{ margin: 0 }}>
          <picture>
            <source media="(prefers-color-scheme: dark)" srcSet={withBase('/screens/media-dark.png')} />
            <img src={withBase('/screens/media-light.png')} alt="The Media page in MaiPai Home: songs, albums and podcasts shown as cover art in rows." style={{ display: 'block', width: '100%', height: 'auto' }} />
          </picture>
          <figcaption className="cap">The Media page in the demo household.</figcaption>
        </figure>
      </div>
      <Stats />
      <Section alt eyebrow="Who it is for" title="For just you, or the whole household." sub="Home scales down as well as up, and every part is optional. Use it alone, with a partner, or with a house full of kids, and switch on only what you need.">
        <InfoCards items={[
          { title: 'Just you', text: 'Your memory, your voice and your own studio. No one else’s rules to work around.', tag: 'One person' },
          { title: 'A couple or roommates', text: 'Separate profiles and private memory, with a shared library.', tag: 'Two or more adults' },
          { title: 'A family with kids', text: 'Child and teen profiles, ratings, passcodes and a child view.', tag: 'Parents and children' },
          { title: 'Private by default', text: 'Chats, photos and voice stay on your own computer.', tag: 'Nothing leaves' },
          { title: 'Everything in one place', text: 'Chat, pictures, video, music, podcasts and news in one app. No juggling apps, logins or subscriptions.', tag: 'All in one' },
          { title: 'No per-use fees', text: 'No per-picture, per-song or per-clip fees on your own hardware.', tag: 'Your own hardware' },
        ]} />
      </Section>
      <Section eyebrow="Familiar, then further" title="The best features of today's apps, in one place. Each one pushed further." sub="We took what people love most, brought it under one roof, then built past it, and took out the annoyances.">
        <FamiliarCards items={[
          { from: 'Spotify DJ', does: 'A DJ that talks between songs, set to off, minimal or full', added: 'song facts, artist bios and lyric translation as it plays, plus your own radio.' },
          { from: 'Apple Podcasts', does: 'Follow, queue, chapters and offline listening', added: 'snips with notes, transcript search that jumps to the exact spot, and skip rules for every show.' },
          { from: 'NotebookLM', does: 'Podcasts and briefings made for you', added: 'a daily news briefing read by a synth anchor you choose, built from your own news.' },
          { from: 'Suno', does: 'Songs, bands and albums from a sentence', added: 'stem splitting with karaoke, a full studio mixer, and covers and restyles of real songs.' },
          { from: 'CapCut', does: 'Fast video editing and captions', added: 'editing by just asking in chat, cutting to the beat, and whole films from one sentence.' },
          { from: 'Perplexity', does: 'Researched answers with sources', added: 'a flag on claims it cannot support, and offline Wikipedia and reference books.' },
        ]} />
        <Chips items={['No ads', 'No upsells', 'No tracking', 'No paywalls']} />
      </Section>
      <Section eyebrow="Features" title="What Home does." sub="Pick a feature to see what you can do with it and where to read more.">
        <AreaCards areas={areas.slice(0, 6)} base={featuresBase} product="home" />
        <p style={{ marginTop: 22 }}><Link className="btn" href={site.featuresHref}>See all {areas.length} features &rarr;</Link></p>
      </Section>
      <Section alt eyebrow="Integrations" title="Works with the things you already run." sub="Home Assistant, Telegram, Uptime Kuma and more. Each one says what you need and what it sends out.">
        <p><Link className="btn" href={site.integrationsHref ?? '/integrations'}>See all integrations &rarr;</Link></p>
      </Section>
      <StackBand stackHref={site.sister.href} />
      <Sponsors />
      <Footer site={site} />
    </Kit>
  );
}

function Stats() {
  return (
    <div className="wrap" style={{ paddingBottom: 8 }}>
      <div className="stats">
        {[['0', 'subscriptions'], ['0', 'ads or tracking'], [String(areas.length), 'things you can do'], ['1', 'command to install']].map(([v, l]) => (
          <div className="stat" key={l}><b>{v}</b><small>{l}</small></div>
        ))}
      </div>
    </div>
  );
}
