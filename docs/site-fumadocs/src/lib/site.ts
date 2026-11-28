import type { Area, SiteConfig } from '@/kit/types';

export const site: SiteConfig = {
  product: 'home',
  name: 'MaiPai Home',
  repo: { user: 'getmaipai', repo: 'home' },
  logo: { light: '/brand/maipai-home-logo-light.png', dark: '/brand/maipai-home-logo-dark.png' },
  sister: { name: 'Stack', href: 'https://github.com/getmaipai/stack' },
  docsHref: '/docs/user',
  featuresHref: '/features',
  getStartedHref: '/docs/user',
  sponsorHref: 'https://github.com/sponsors/getmaipai',
  privacyHref: '/docs/user',
};

export const installCommand = 'curl -fsSL https://raw.githubusercontent.com/getmaipai/home/main/scripts/install.sh | sudo bash';

// The 12 feature areas. Detail pages live at /docs/features/<slug> (another job owns them and
// the features data file; this list should be generated from it once it lands).
export const featuresBase = '/docs/features';
export const areas: Area[] = [
  { slug: 'chat', title: 'Chat', line: 'Memory, thinking levels and ask-once actions with undo.', icon: 'chat' },
  { slug: 'voice', title: 'Voice', line: 'Natural talk, laughs, voice clone and a wake word.', icon: 'voice' },
  { slug: 'pictures', title: 'Pictures', line: 'Create, edit by asking, swap clothes, erase, upscale.', icon: 'pictures' },
  { slug: 'video', title: 'Video and films', line: 'Clips, a film from one sentence, chat editing.', icon: 'video' },
  { slug: 'music', title: 'Music', line: 'Songs, bands, stems, a studio mixer and an AI DJ.', icon: 'music' },
  { slug: 'podcasts', title: 'Podcasts', line: 'Follow, download, skip intros, snip clips, search transcripts.', icon: 'podcasts' },
  { slug: 'news', title: 'News', line: 'Summaries written on your computer, read aloud.', icon: 'news' },
  { slug: 'search', title: 'Search and reference', line: 'Sourced research and offline Wikipedia.', icon: 'search' },
  { slug: 'memory', title: 'Memory', line: 'Remembers what you say. You decide what it keeps.', icon: 'memory' },
  { slug: 'family', title: 'Family and safety', line: 'Profiles, ratings, passcodes and a child view.', icon: 'family' },
  { slug: 'companions', title: 'Companions and robot', line: 'A companion with a look, a voice and a life.', icon: 'companions' },
  { slug: 'apps', title: 'Apps and house', line: 'Weather, books, radio, smart home, backups and updates.', icon: 'apps' },
];
