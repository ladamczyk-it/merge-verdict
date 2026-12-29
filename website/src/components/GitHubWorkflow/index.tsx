import { type CSSProperties, type ReactNode, useEffect, useState } from 'react';

import { ClaimThreads } from './ClaimThreads';
import { JudgeAndVerdict } from './JudgeAndVerdict';
import styles from './styles.module.css';
import { WorkflowDiff } from './WorkflowDiff';

interface IStep {
  id: string;
  label: string;
  accent: string;
  bg: string;
}

const STEPS: readonly IStep[] = [
  { id: 'webhook', label: 'Webhook', accent: '#d2a8ff', bg: 'rgb(163 113 247 / 18%)' },
  { id: 'preflight', label: 'Preflight', accent: '#3fb950', bg: 'rgb(63 185 80 / 16%)' },
  { id: 'prosecutor', label: 'Prosecutor', accent: '#f43f5e', bg: 'rgb(244 63 94 / 16%)' },
  { id: 'attorney', label: 'Attorney', accent: '#0ea5e9', bg: 'rgb(14 165 233 / 16%)' },
  { id: 'evaluate', label: 'Rebuttal', accent: '#f43f5e', bg: 'rgb(244 63 94 / 16%)' },
  { id: 'judge', label: 'Judge', accent: '#f59e0b', bg: 'rgb(245 158 11 / 16%)' },
  { id: 'verdict', label: 'PR status', accent: '#f85149', bg: 'rgb(248 81 73 / 18%)' },
];

const LAST_STEP = STEPS.length - 1;
const STEP_MS = 4000;

function getStepPillClass(idx: number, step: number): string {
  if (idx === step) {
    return `${styles.stepPill} ${styles.stepPillActive}`;
  }
  if (idx < step) {
    return `${styles.stepPill} ${styles.stepPillDone}`;
  }
  return styles.stepPill;
}

function getPlayLabel(playing: boolean, step: number): string {
  if (playing) {
    return 'Pause';
  }
  return step >= LAST_STEP ? 'Replay' : 'Play';
}

export const GitHubWorkflow = (): ReactNode => {
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(true);

  useEffect(() => {
    if (!playing || typeof window === 'undefined') {
      return undefined;
    }
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const reducedTimer = window.setTimeout(() => {
        setStep(LAST_STEP);
        setPlaying(false);
      }, 0);
      return () => window.clearTimeout(reducedTimer);
    }
    if (step >= LAST_STEP) {
      const stopTimer = window.setTimeout(() => {
        setPlaying(false);
      }, 0);
      return () => window.clearTimeout(stopTimer);
    }
    const timer = window.setTimeout(() => {
      setStep((current) => Math.min(current + 1, LAST_STEP));
    }, STEP_MS);
    return () => window.clearTimeout(timer);
  }, [playing, step]);

  const selectStep = (next: number) => {
    setPlaying(false);
    setStep(next);
  };

  const togglePlay = () => {
    if (playing) {
      setPlaying(false);
      return;
    }
    if (step >= LAST_STEP) {
      setStep(0);
    }
    setPlaying(true);
  };

  const progress = ((step + 1) / STEPS.length) * 100;
  const changesRequested = step >= LAST_STEP;

  return (
    <section
      aria-label="Animated GitHub pull request review debate workflow"
      className={styles.shell}
      role="region"
    >
      <header className={styles.topbar}>
        <div className={styles.prHeading}>
          <div className={styles.prTitleRow}>
            <span className={styles.prTitle}>feat(auth): refresh session token before expiry</span>
            <span className={styles.prNumber}>#118</span>
          </div>
          <div className={styles.prMeta}>
            <span className={styles.openBadge}>Open</span>
            <span
              className={changesRequested ? styles.statusBadgeBlocked : styles.statusBadgePending}
            >
              {changesRequested ? 'Changes requested' : 'Review pending'}
            </span>
            <span className={styles.branch}>feat/token-refresh</span>
            <span>→</span>
            <span className={styles.branch}>main</span>
            <span className={styles.diffPlus}>+48</span>
            <span className={styles.diffMinus}>-12</span>
          </div>
        </div>
        <div className={styles.controls}>
          <button
            aria-label="Previous step"
            className={styles.ctrlBtn}
            onClick={() => selectStep(step === 0 ? LAST_STEP : step - 1)}
            type="button"
          >
            Prev
          </button>
          <button
            aria-pressed={playing}
            className={styles.ctrlBtn}
            onClick={togglePlay}
            type="button"
          >
            {getPlayLabel(playing, step)}
          </button>
          <button
            aria-label="Next step"
            className={styles.ctrlBtn}
            onClick={() => selectStep(step >= LAST_STEP ? 0 : step + 1)}
            type="button"
          >
            Next
          </button>
        </div>
      </header>

      <nav aria-label="Workflow steps" className={styles.stepBar}>
        {STEPS.map((item, idx) => (
          <button
            aria-current={idx === step ? 'step' : undefined}
            className={getStepPillClass(idx, step)}
            key={item.id}
            onClick={() => selectStep(idx)}
            style={
              idx === step
                ? ({ '--pill-accent': item.accent, '--pill-bg': item.bg } as CSSProperties)
                : undefined
            }
            type="button"
          >
            <span aria-hidden="true" className={styles.stepDot} />
            <span>{item.label}</span>
          </button>
        ))}
      </nav>

      <div className={styles.body}>
        <div className={styles.intakeRow}>
          <span className={styles.intakeTag}>pull_request · opened</span>
          <span className={styles.intakeCheck}>✓ HMAC verified · write access ok</span>
          <span className={styles.intakeCase}>Case 42 · SQLite queue</span>
        </div>
        <WorkflowDiff step={step} />
        <ClaimThreads step={step} />
        <JudgeAndVerdict step={step} />
      </div>

      <div aria-hidden="true" className={styles.progressTrack}>
        <div className={styles.progressFill} style={{ width: `${progress}%` }} />
      </div>
    </section>
  );
};
