import type { CSSProperties, ReactNode } from 'react';

import styles from './styles.module.css';

const PROSECUTOR_STYLE = { '--role-color': '#f43f5e' } as CSSProperties;
const ATTORNEY_STYLE = { '--role-color': '#0ea5e9' } as CSSProperties;
const JUDGE_STYLE = { '--role-color': '#f59e0b' } as CSSProperties;

const stageClass = (visible: boolean): string =>
  `${styles.stage} ${visible ? styles.stageVisible : ''}`;

function getC2BadgeClass(step: number): string {
  if (step >= 5) {
    return `${styles.badge} ${styles.badgeSustained}`;
  }
  if (step >= 4) {
    return `${styles.badge} ${styles.badgeDeadlock}`;
  }
  return `${styles.badge} ${styles.badgeBlocker}`;
}

function getC2BadgeLabel(step: number): string {
  if (step >= 5) {
    return 'SUSTAINED';
  }
  if (step >= 4) {
    return 'DEADLOCK';
  }
  return 'BLOCKER';
}

export const ClaimThreads = ({ step }: { step: number }): ReactNode => {
  const threadsVisible = step >= 2;
  const attorneyVisible = step >= 3;
  const rebuttalVisible = step >= 4;
  const judgeVisible = step >= 5;

  return (
    <div
      aria-hidden={!threadsVisible}
      className={`${styles.threadGrid} ${stageClass(threadsVisible)}`}
    >
      <article
        className={rebuttalVisible ? `${styles.thread} ${styles.threadResolved}` : styles.thread}
      >
        <div className={styles.threadHeader}>
          <div>
            <span className={styles.claimCode}>C1</span>{' '}
            <span className={styles.anchor}>refresh.ts:142</span>
          </div>
          <span
            className={
              rebuttalVisible
                ? `${styles.badge} ${styles.badgeResolved}`
                : `${styles.badge} ${styles.badgeBlocker}`
            }
          >
            {rebuttalVisible ? 'RESOLVED' : 'BLOCKER'}
          </span>
        </div>
        <div className={styles.messages}>
          <div className={styles.msg} style={PROSECUTOR_STYLE}>
            <div className={styles.msgMeta}>
              <span className={styles.roleName}>Prosecutor</span>
              <span className={styles.engine}>claude</span>
              <span className={styles.statusChip}>OPEN</span>
            </div>
            <p className={styles.msgText}>
              Concurrent calls could trigger two refreshes and revoke the fresh token.
            </p>
          </div>

          <div
            aria-hidden={!attorneyVisible}
            className={`${styles.msg} ${stageClass(attorneyVisible)}`}
            style={ATTORNEY_STYLE}
          >
            <div className={styles.msgMeta}>
              <span className={styles.roleName}>Attorney</span>
              <span className={styles.engine}>agy</span>
              <span className={styles.statusChip}>DEFENDED</span>
            </div>
            <p className={styles.msgText}>
              Calls are already single-flight inside <code>refreshSession()</code>.
            </p>
            <div className={styles.quote}>
              <span className={styles.quoteVerified}>✓ verified</span>
              <span>refresh.ts:118 · inFlight ??= requestRefresh()</span>
            </div>
          </div>

          <div
            aria-hidden={!rebuttalVisible}
            className={`${styles.msg} ${stageClass(rebuttalVisible)}`}
            style={PROSECUTOR_STYLE}
          >
            <div className={styles.msgMeta}>
              <span className={styles.roleName}>Prosecutor</span>
              <span className={styles.engine}>claude</span>
              <span className={styles.statusChip}>DISMISSED</span>
            </div>
            <p className={styles.msgText}>Single-flight guard confirmed. Resolving thread.</p>
          </div>
        </div>
      </article>

      <article
        className={judgeVisible ? `${styles.thread} ${styles.threadBlocked}` : styles.thread}
      >
        <div className={styles.threadHeader}>
          <div>
            <span className={styles.claimCode}>C2</span>{' '}
            <span className={styles.anchor}>retry.ts:34–41</span>
          </div>
          <span className={getC2BadgeClass(step)}>{getC2BadgeLabel(step)}</span>
        </div>
        <div className={styles.messages}>
          <div className={styles.msg} style={PROSECUTOR_STYLE}>
            <div className={styles.msgMeta}>
              <span className={styles.roleName}>Prosecutor</span>
              <span className={styles.engine}>claude</span>
              <span className={styles.statusChip}>OPEN</span>
            </div>
            <p className={styles.msgText}>
              5xx branch returns before the counter, so retries can loop indefinitely.
            </p>
          </div>

          <div
            aria-hidden={!attorneyVisible}
            className={`${styles.msg} ${stageClass(attorneyVisible)}`}
            style={ATTORNEY_STYLE}
          >
            <div className={styles.msgMeta}>
              <span className={styles.roleName}>Attorney</span>
              <span className={styles.engine}>agy</span>
              <span className={styles.statusChip}>DEFENDED</span>
            </div>
            <p className={styles.msgText}>
              Loop is capped by <code>maxAttempts</code> declared above the retry block.
            </p>
            <div className={styles.quote}>
              <span className={styles.quoteVerified}>✓ verified</span>
              <span>retry.ts:29 · const maxAttempts = 3</span>
            </div>
          </div>

          <div
            aria-hidden={!rebuttalVisible}
            className={`${styles.msg} ${stageClass(rebuttalVisible)}`}
            style={PROSECUTOR_STYLE}
          >
            <div className={styles.msgMeta}>
              <span className={styles.roleName}>Prosecutor</span>
              <span className={styles.engine}>claude</span>
              <span className={styles.statusChip}>UPHELD</span>
            </div>
            <p className={styles.msgText}>
              Line 34 returns before <code>attempts += 1</code>, so the cap never triggers.
            </p>
          </div>

          <div
            aria-hidden={!judgeVisible}
            className={`${styles.msg} ${stageClass(judgeVisible)}`}
            style={JUDGE_STYLE}
          >
            <div className={styles.msgMeta}>
              <span className={styles.roleName}>Judge</span>
              <span className={styles.engine}>claude</span>
              <span className={styles.statusChip}>SUSTAINED</span>
            </div>
            <p className={styles.msgText}>
              Early return bypasses <code>attempts</code>. Deadlock ruled; thread stays open.
            </p>
          </div>
        </div>
      </article>
    </div>
  );
};
