import type { ReactNode } from 'react';

import styles from './styles.module.css';

const stageClass = (visible: boolean): string =>
  `${styles.stage} ${visible ? styles.stageVisible : ''}`;

export const JudgeAndVerdict = ({ step }: { step: number }): ReactNode => {
  const judgeVisible = step >= 5;
  const verdictVisible = step >= 6;
  return (
    <>
      <div
        aria-hidden={!judgeVisible}
        className={`${styles.judgeCard} ${stageClass(judgeVisible)}`}
      >
        <span className={styles.judgeLabel}>Judge</span>
        <span className={styles.engine}>claude</span>
        <span className={`${styles.badge} ${styles.badgeDeadlock}`}>1 deadlock ruled</span>
        <p className={styles.judgeText}>
          Ruled only on deadlocked C2 (C1 was already settled). Closing summary posted.
        </p>
      </div>

      <div
        aria-hidden={!verdictVisible}
        className={`${styles.verdictCard} ${styles.verdictCardBlocked} ${stageClass(verdictVisible)}`}
      >
        <div className={styles.verdictLeft}>
          <div className={styles.verdictTitleBlocked}>
            <span>Changes requested by Merge Verdict</span>
          </div>
          <div className={styles.verdictReason}>
            decideVerdict(): C2 SUSTAINED (BLOCKER) · PR status updated: Review pending → Changes
            requested
          </div>
        </div>
        <span className={styles.verdictPillBlocked}>REQUEST_CHANGES · code-decided</span>
      </div>
    </>
  );
};
