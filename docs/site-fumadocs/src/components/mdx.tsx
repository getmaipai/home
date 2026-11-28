import defaultMdxComponents from 'fumadocs-ui/mdx';
import { Shot } from './shot';
import { DocCards, FeatureCards, FeatureHero, Status } from './features';
import { IntegrationCards, IntegrationHero } from './integrations';
import type { MDXComponents } from 'mdx/types';

export function getMDXComponents(components?: MDXComponents) {
  return {
    ...defaultMdxComponents,
    Shot,
    DocCards,
    FeatureCards,
    FeatureHero,
    IntegrationCards,
    IntegrationHero,
    Status,
    ...components,
  } satisfies MDXComponents;
}

export const useMDXComponents = getMDXComponents;

declare global {
  type MDXProvidedComponents = ReturnType<typeof getMDXComponents>;
}
