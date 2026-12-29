export const FEEDBACK_TASKS = ['CLAIMS', 'DEFENSE', 'EVALUATION', 'VERDICT'] as const;

export type FeedbackTask = (typeof FEEDBACK_TASKS)[number];

export const CLAIM_CATEGORIES = [
  'CORRECTNESS',
  'SECURITY',
  'TYPE_OR_CONTRACT',
  'ERROR_HANDLING',
  'STATE_OR_CONCURRENCY',
  'PERFORMANCE',
  'TEST_GAP',
  'MAINTAINABILITY',
  'OTHER',
] as const;

export type ClaimCategory = (typeof CLAIM_CATEGORIES)[number];

export const DEFENSE_CATEGORIES = [
  'MISSING_REPO_CONTEXT',
  'ENFORCED_ELSEWHERE',
  'MISREAD_DIFF',
  'INTENTIONAL_TRADEOFF',
  'UNREACHABLE_PATH',
  'SEVERITY_OVERSTATED',
  'VALID_DEFECT',
  'OTHER',
] as const;

export type DefenseCategory = (typeof DEFENSE_CATEGORIES)[number];

export const EVALUATION_CATEGORIES = [
  'CONVINCED_BY_CITATION',
  'MISSING_CONTEXT_ACKNOWLEDGED',
  'INSUFFICIENT_EVIDENCE',
  'REMAINING_EDGE_CASE',
  'SEVERITY_DISPUTED',
  'OTHER',
] as const;

export type EvaluationCategory = (typeof EVALUATION_CATEGORIES)[number];

export const VERDICT_CATEGORIES = [
  'PROSECUTOR_MISSED_CONTEXT',
  'EVIDENCE_SUFFICIENT',
  'EVIDENCE_INSUFFICIENT',
  'CONCRETE_FAILURE_PATH',
  'SPECULATIVE',
  'SEVERITY_CALIBRATION',
  'OTHER',
] as const;

export type VerdictCategory = (typeof VERDICT_CATEGORIES)[number];

export const categorySchema = (
  categories: readonly string[]
): { type: 'string'; enum: string[]; description: string } => ({
  type: 'string',
  enum: [...categories],
  description: 'Closed reason category for internal stats only; use OTHER if none fits.',
});
