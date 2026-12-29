import type { ReactNode } from 'react';

import styles from './styles.module.css';

export const JudgeAndVerdict = ({ step }: { step: number }): ReactNode => (
  <>
    {step >= 5 && (
      <div className={styles.judgeCard}>
        <span className={styles.judgeLabel}>Judge</span>
        <span className={styles.engine}>claude</span>
        <span className={`${styles.badge} ${styles.badgeOpen}`}>0 deadlocks</span>
        <p className={styles.judgeText}>
          Closing summary posted — C1 resolved via verified single-flight guard, C2 noted as
          non-blocking follow-up.
        </p>
      </div>
    )}

    {step >= 6 && (
      <div className={styles.verdictCard}>
        <div className={styles.verdictLeft}>
          <div className={styles.verdictTitle}>
            <span>✓ Approved by Merge Verdict</span>
          </div>
          <div className={styles.verdictReason}>
            decideVerdict(): 0 blocking conceded/sustained · diff 100% read · block_on_severities:
            [BLOCKER]
          </div>
        </div>
        <span className={styles.verdictPill}>APPROVE · code-decided</span>
      </div>
    )}
  </>
);
