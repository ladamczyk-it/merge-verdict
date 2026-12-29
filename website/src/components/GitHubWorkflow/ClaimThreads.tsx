import type { CSSProperties, ReactNode } from 'react';

import styles from './styles.module.css';

const PROSECUTOR_STYLE = { '--role-color': '#f43f5e' } as CSSProperties;
const ATTORNEY_STYLE = { '--role-color': '#0ea5e9' } as CSSProperties;

export const ClaimThreads = ({ step }: { step: number }): ReactNode => {
  const c1Resolved = step >= 4;
  return (
    <div className={styles.threadGrid}>
      <article className={c1Resolved ? `${styles.thread} ${styles.threadResolved}` : styles.thread}>
        <div className={styles.threadHeader}>
          <div>
            <span className={styles.claimCode}>C1</span>{' '}
            <span className={styles.anchor}>refresh.ts:142</span>
          </div>
          <span
            className={
              c1Resolved
                ? `${styles.badge} ${styles.badgeResolved}`
                : `${styles.badge} ${styles.badgeBlocker}`
            }
          >
            {c1Resolved ? 'RESOLVED' : 'BLOCKER'}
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

          {step >= 3 && (
            <div className={styles.msg} style={ATTORNEY_STYLE}>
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
          )}

          {step >= 4 && (
            <div className={styles.msg} style={PROSECUTOR_STYLE}>
              <div className={styles.msgMeta}>
                <span className={styles.roleName}>Prosecutor</span>
                <span className={styles.engine}>claude</span>
                <span className={styles.statusChip}>DISMISSED</span>
              </div>
              <p className={styles.msgText}>Single-flight guard confirmed. Resolving thread.</p>
            </div>
          )}
        </div>
      </article>

      <article className={styles.thread}>
        <div className={styles.threadHeader}>
          <div>
            <span className={styles.claimCode}>C2</span>{' '}
            <span className={styles.anchor}>refresh.ts:126</span>
          </div>
          <span className={`${styles.badge} ${styles.badgeWarning}`}>WARNING</span>
        </div>
        <div className={styles.messages}>
          <div className={styles.msg} style={PROSECUTOR_STYLE}>
            <div className={styles.msgMeta}>
              <span className={styles.roleName}>Prosecutor</span>
              <span className={styles.engine}>claude</span>
              <span className={styles.statusChip}>OPEN</span>
            </div>
            <p className={styles.msgText}>
              5xx retry loop has no upper bound on transient auth outages.
            </p>
          </div>

          {step >= 3 && (
            <div className={styles.msg} style={ATTORNEY_STYLE}>
              <div className={styles.msgMeta}>
                <span className={styles.roleName}>Attorney</span>
                <span className={styles.engine}>agy</span>
                <span className={styles.statusChip}>CONCEDED</span>
              </div>
              <p className={styles.msgText}>
                Valid issue — leaving open as non-blocking warning to cap retries.
              </p>
            </div>
          )}
        </div>
      </article>
    </div>
  );
};
