export type SiteConfig = {
  product: 'home' | 'stack';
  name: string; // "MaiPai Home"
  repo: { user: string; repo: string };
  logo: { light: string; dark: string }; // public paths, no base path
  sister: { name: string; href: string };
  docsHref: string;
  featuresHref: string;
  integrationsHref?: string; // optional: only products with an Integrations directory set it
  getStartedHref: string;
  sponsorHref: string;
  privacyHref: string;
};
export type Area = { slug: string; title: string; line: string; icon: string };
