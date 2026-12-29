import { createConfig } from '@internal/docusaurus-theme/config';

import packageJson from '../package.json' with { type: 'json' };

const config = createConfig({
  tool: 'merge-verdict',
  title: 'Merge Verdict',
  tagline: packageJson.description,
  version: packageJson.version,
  logo: 'img/logo.svg',
});

const siteUrl = 'https://merge-verdict.adamczyk.ovh';
const repository = 'https://github.com/ladamczyk-it/merge-verdict';
const releasesUrl = `${repository}/releases`;

// @internal/docusaurus-theme assumes an MIT-licensed @ladamczyk/* npm CLI related to qoq.
// Merge Verdict is a self-hosted Docker app (GHCR), so replace the JSON-LD script tag here.
const jsonLd = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'WebSite',
      '@id': `${siteUrl}/#website`,
      name: 'Merge Verdict',
      description: packageJson.description,
      url: siteUrl,
      author: {
        '@type': 'Person',
        '@id': 'https://adamczyk.ovh/#person',
        name: 'Łukasz Adamczyk',
        url: 'https://adamczyk.ovh/',
        sameAs: ['https://github.com/ladamczyk-it', 'https://www.linkedin.com/in/ladamczyk-it/'],
      },
      publisher: { '@id': 'https://adamczyk.ovh/#person' },
      isPartOf: { '@id': 'https://adamczyk.ovh/#website' },
    },
    {
      '@type': 'SoftwareApplication',
      '@id': `${siteUrl}/#software`,
      name: 'Merge Verdict',
      description: packageJson.description,
      url: siteUrl,
      softwareVersion: packageJson.version,
      applicationCategory: 'DeveloperApplication',
      operatingSystem: 'Linux',
      downloadUrl: releasesUrl,
      codeRepository: repository,
      sameAs: [repository, releasesUrl],
      author: { '@id': 'https://adamczyk.ovh/#person' },
    },
  ],
};

const headTags = (config.headTags ?? []).map((tag) =>
  typeof tag === 'object' &&
  tag.tagName === 'script' &&
  tag.attributes?.type === 'application/ld+json'
    ? {
        ...tag,
        innerHTML: JSON.stringify(jsonLd).replaceAll('<', '\\u003c'),
      }
    : tag
);

// Template sync never bumps `@docusaurus/theme-mermaid`, so bump it alongside `@docusaurus/core`.
export default {
  ...config,
  headTags,
  markdown: { ...config.markdown, mermaid: true },
  themes: ['@docusaurus/theme-mermaid', ...(config.themes ?? [])],
};
