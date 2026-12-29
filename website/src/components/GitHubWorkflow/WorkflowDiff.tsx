import type { ReactNode } from 'react';

import styles from './styles.module.css';

const DIFF_LINES = [
  { num: 141, text: 'export async function getValidToken(): Promise<string> {' },
  { num: 142, text: '  if (isExpiringSoon(current)) return refreshSession();', flag: true },
  { num: 143, text: '  return current.accessToken;' },
  { num: 144, text: '}' },
];

function getFlaggedLineClass(step: number): string {
  if (step >= 4) {
    return `${styles.diffLine} ${styles.diffLineResolved}`;
  }
  if (step >= 2) {
    return `${styles.diffLine} ${styles.diffLineFlagged}`;
  }
  return `${styles.diffLine} ${styles.diffLineAdded}`;
}

export const WorkflowDiff = ({ step }: { step: number }): ReactNode => {
  const line142Class = getFlaggedLineClass(step);
  return (
    <div className={styles.diffCard}>
      <div className={styles.diffHeader}>
        <span className={styles.diffPath}>src/auth/refresh.ts</span>
        <span className={styles.preflightBadge}>preflight: 3 files · 100% read</span>
      </div>
      <pre className={styles.diffCode}>
        {DIFF_LINES.map(({ num, text, flag }) => (
          <div className={flag ? line142Class : styles.diffLine} key={num}>
            <span className={styles.lineNo}>{num}</span>
            <span>{text}</span>
          </div>
        ))}
      </pre>
    </div>
  );
};
