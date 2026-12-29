import type { ReactNode } from 'react';

import { PageMetadata } from '@docusaurus/theme-common';
import { HomePage } from '@internal/docusaurus-theme/HomePage';
import frame from '@internal/docusaurus-theme/terminal-window.module.css';
import { TerminalWindow } from '@internal/docusaurus-theme/TerminalWindow';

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
      <TerminalWindow label="Example debate flow on a GitHub pull request">
        <div className={frame.terminal}>
          <div className={frame.prompt}>Case 42 · PR #118 · opened</div>
          <div>turn 1 [prosecutor/claude] raised C1 (BLOCKER), C2 (WARNING)</div>
          <div>turn 2 [attorney/agy] C1 DEFENDED (verified quote), C2 CONCEDED</div>
          <div>turn 3 [prosecutor/claude] C1 DISMISSED</div>
          <div>turn 4 [judge/claude] 0 deadlocks, closing summary ready</div>
          <div>✔ verdict: COMMENT (code-decided) — posted to GitHub</div>
        </div>
      </TerminalWindow>
    </HomePage>
  </>
);

export default Home;
