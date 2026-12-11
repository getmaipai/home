import features from '../../features.json';
import type { Area, SiteConfig } from '@maipai/docs-kit/types';

export const site: SiteConfig = {
  product: 'home',
  name: 'MaiPai Home',
  repo: { user: 'getmaipai', repo: 'home' },
  logo: { light: '/brand/maipai-home-logo-light.png', dark: '/brand/maipai-home-logo-dark.png' },
  docsHref: '/docs/user',
  featuresHref: '/features',
  footerLinks: [{ text: 'Integrations', href: '/integrations' }, { text: 'MaiPai Stack', href: 'https://getmaipai.github.io/stack' }],
  getStartedHref: '/docs/user',
  sponsorHref: 'https://github.com/sponsors/JesseWebDotCom',
  privacyHref: '/docs/user/privacy-and-safety/what-never-leaves',
  legalHref: '/legal',
  aboutHref: '/about',
};

export const featuresHref = '/features';
export const stackHref = 'https://getmaipai.github.io/stack';
export const installCommand = 'curl -fsSL https://raw.githubusercontent.com/getmaipai/home/main/scripts/install.sh | sudo bash';

// The feature areas come from features.json (the one feature source); detail pages are at /docs/features/<slug>.
export const featuresBase = '/docs/features';
export const areas: Area[] = features.areas.map((a) => ({ slug: a.slug, title: a.name, line: a.card, icon: a.icon }));
