import type { ReactNode } from 'react';

import { PageMetadata } from '@docusaurus/theme-common';
import { HomePage } from '@internal/docusaurus-theme/HomePage';

import { GitHubWorkflow } from '../components/GitHubWorkflow';

const TITLE = 'Merge Verdict: adversarial AI pull request reviews';

const DESCRIPTION =
  'Self-hosted Docker service that reviews GitHub pull requests via a prosecutor, attorney, and judge debate on your local Claude Code and Antigravity CLIs.';

const KEYWORDS = [
  'GitHub pull request review',
  'AI code review',
  'adversarial review',
  'Claude Code',
  'Antigravity CLI',
  'self-hosted Docker',
];

const FEATURES = [
  {
    title: 'Adversarial debate cuts noise',
    description:
      'A prosecutor raises numbered claims, an attorney defends or concedes them with verified repo quotes, and a judge settles deadlocks and writes the closing summary.',
  },
  {
    title: 'Code decides the verdict',
    description:
      'Application code — never an LLM — picks APPROVE, REQUEST_CHANGES, or COMMENT from claim states, block_on_severities, and whether reading the diff was complete.',
  },
  {
    title: 'Uses your own subscriptions',
    description:
      'Runs Claude Code and Antigravity (agy) CLIs inside one SQLite-backed Docker container (amd64 / arm64). No Redis and no separate LLM API keys.',
  },
  {
    title: 'Built for untrusted PR code',
    description:
      'Roles start in an empty temp directory with native file and shell tools off, reading the clone only through a read-only repo MCP server.',
  },
];

const INSTALL = `curl -fsSLO https://github.com/ladamczyk-it/merge-verdict/releases/latest/download/docker-compose.yml
curl -fsSL https://github.com/ladamczyk-it/merge-verdict/releases/latest/download/.env.example -o .env
docker compose pull && docker compose up -d`;

const Home = (): ReactNode => (
  <>
    <PageMetadata description={DESCRIPTION} keywords={KEYWORDS} title={TITLE} />
    <HomePage
      features={FEATURES}
      heading="Adversarial AI pull request reviews"
      install={INSTALL}
      opener="A prosecutor raises claims, an attorney checks the code, and a judge settles deadlocks — while code decides the final GitHub verdict."
    >
      <GitHubWorkflow />
    </HomePage>
  </>
);

export default Home;
