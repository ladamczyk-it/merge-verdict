import type { ReactNode } from 'react';

import Link from '@docusaurus/Link';
import { PageMetadata } from '@docusaurus/theme-common';
import githubStyles from '@internal/docusaurus-theme/github-button.module.css';
import styles from '@internal/docusaurus-theme/hero.module.css';
import Layout from '@theme/Layout';

import { GitHubWorkflow } from '../components/GitHubWorkflow';

const TITLE = 'Merge Verdict: adversarial AI pull request reviews';

const DESCRIPTION =
  'Alpha (self-testing) self-hosted Docker service that reviews GitHub pull requests via a prosecutor, attorney, and judge debate on your local Claude Code and Antigravity CLIs.';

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

const Home = (): ReactNode => (
  <Layout>
    <PageMetadata description={DESCRIPTION} keywords={KEYWORDS} title={TITLE} />
    <main>
      <header className={styles.hero}>
        <div className={styles.heroContent}>
          <div className={styles.heroTop}>
            <div className={styles.heroText}>
              <h1 className={styles.heroTitle}>Adversarial AI pull request reviews</h1>
              <p className={styles.heroTagline}>
                A prosecutor raises claims, an attorney checks the code, and a judge settles
                deadlocks — while code decides the final GitHub verdict.
              </p>
            </div>
            <div className={styles.heroActions}>
              <Link className={githubStyles.githubButton ?? ''} to="/docs/">
                Get Started
              </Link>
            </div>
          </div>
        </div>
      </header>
      <GitHubWorkflow />
      <ul className={styles.features}>
        {FEATURES.map(({ title, description }) => (
          <li key={title} className={styles.feature}>
            <h2 className={styles.featureTitle}>{title}</h2>
            <p className={styles.featureDescription}>{description}</p>
          </li>
        ))}
      </ul>
    </main>
  </Layout>
);

export default Home;
