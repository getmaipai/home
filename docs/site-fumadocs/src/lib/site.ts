import features from '../../features.json';
import type { Area, SiteConfig } from '@/kit/types';

export const site: SiteConfig = {
  product: 'home',
  name: 'MaiPai Home',
  repo: { user: 'getmaipai', repo: 'home' },
  logo: { light: '/brand/maipai-home-logo-light.png', dark: '/brand/maipai-home-logo-dark.png' },
  sister: { name: 'Stack', href: 'https://github.com/getmaipai/stack' },
  docsHref: '/docs/user',
  featuresHref: '/features',
  integrationsHref: '/integrations',
  getStartedHref: '/docs/user',
  sponsorHref: 'https://github.com/sponsors/getmaipai',
  privacyHref: '/docs/user',
};

export const installCommand = 'curl -fsSL https://raw.githubusercontent.com/getmaipai/home/main/scripts/install.sh | sudo bash';

// The feature areas come from features.json (the one feature source); detail pages are at /docs/features/<slug>.
export const featuresBase = '/docs/features';
export const areas: Area[] = features.areas.map((a) => ({ slug: a.slug, title: a.name, line: a.card, icon: a.icon }));
