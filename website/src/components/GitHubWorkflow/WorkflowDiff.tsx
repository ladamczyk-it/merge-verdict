import type { ReactNode } from 'react';

import styles from './styles.module.css';

interface IDiffHunk {
  path: string;
  anchor: string;
  lines: { num: number; text: string; flagged?: boolean }[];
}

const HUNKS: readonly IDiffHunk[] = [
  {
    path: 'src/auth/refresh.ts',
    anchor: 'line 142',
    lines: [
      { num: 141, text: 'export async function getValidToken() {' },
      { num: 142, text: '  if (isExpiringSoon(cur)) return refreshSession();', flagged: true },
    ],
  },
  {
    path: 'src/auth/retry.ts',
    anchor: 'lines 34–41',
    lines: [
      { num: 34, text: '  if (res.status >= 500) return retry();', flagged: true },
      { num: 35, text: '  attempts += 1;' },
    ],
  },
];

function getFlaggedClass(path: string, step: number): string {
  if (step < 2) {
    return `${styles.diffLine} ${styles.diffLineAdded}`;
  }
  if (path.endsWith('refresh.ts') && step >= 4) {
    return `${styles.diffLine} ${styles.diffLineResolved}`;
  }
  return `${styles.diffLine} ${styles.diffLineFlagged}`;
}

export const WorkflowDiff = ({ step }: { step: number }): ReactNode => {
  const visible = step >= 1;
  return (
    <div
      aria-hidden={!visible}
      className={`${styles.diffGrid} ${styles.stage} ${visible ? styles.stageVisible : ''}`}
    >
      {HUNKS.map((hunk) => (
        <div className={styles.diffCard} key={hunk.path}>
          <div className={styles.diffHeader}>
            <span className={styles.diffPath}>{hunk.path}</span>
            <span className={styles.preflightBadge}>{hunk.anchor}</span>
          </div>
          <pre className={styles.diffCode}>
            {hunk.lines.map(({ num, text, flagged }) => (
              <div
                className={flagged ? getFlaggedClass(hunk.path, step) : styles.diffLine}
                key={num}
              >
                <span className={styles.lineNo}>{num}</span>
                <span>{text}</span>
              </div>
            ))}
          </pre>
        </div>
      ))}
    </div>
  );
};
