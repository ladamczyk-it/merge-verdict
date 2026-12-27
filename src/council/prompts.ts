import { allowedDowngrades, askedClaims, claimLimit, type ReviewScope } from './transitions.js';
import { cleanText, createDelimiters } from './untrusted-text.js';

import type { CarriedClaim } from './carried-claims.js';
import type { PromptComment, SelectedComments } from './comment-budget.js';
import type { Case, CaseEvent, Claim } from '#generated/prisma/client.js';
import type { PreflightFacts } from '#src/git/preflight-facts.js';

type PullRequestText = Pick<Case, 'prTitle' | 'prBody'>;

type DebatedClaim = Pick<
  Claim,
  | 'code'
  | 'status'
  | 'filePath'
  | 'startLine'
  | 'endLine'
  | 'severity'
  | 'title'
  | 'objection'
  | 'defenseText'
  | 'defenseCitation'
  | 'proposedSeverity'
> &
  Partial<Pick<Claim, 'isFixOnly' | 'followUpStatus'>>;

type Turn = Pick<CaseEvent, 'turn' | 'payload'>;

type ClaimReplies = Record<string, PromptComment[]>;

type DiffScope = Pick<ReviewScope, 'isIncremental' | 'fullDiffReason'>;

// Fixed text only: these are instructions, so nothing from the pull request may get in.
const diffNotices = {
  incremental:
    'The diff holds only the changes since the last summary, without what was merged in from the base branch, so a file missing from it may still be part of the pull request.',
  base_changed:
    "The whole diff is shown again, because the pull request's base branch changed since the last summary.",
  incomplete_prior: 'The whole diff is shown again, because the last reading was not complete.',
  inseparable:
    'The whole diff is shown again, because the new changes could not be separated from the earlier ones.',
};

function diffNotice({ isIncremental, fullDiffReason }: DiffScope): string[] {
  const shown = isIncremental ? 'incremental' : fullDiffReason;

  return shown ? [diffNotices[shown]] : [];
}

interface Reasons {
  evaluations?: { code: string; reason: string }[];
  followUps?: { code: string; reason: string }[];
}

// The payloads were validated before they were saved.
function lastReasons(events: Turn[]): Map<string, string> {
  const newestFirst = events
    .toSorted((first, second) => second.turn - first.turn)
    .map(({ payload }) => payload as Reasons);
  const followUps = newestFirst.flatMap((payload) => payload.followUps ?? []);
  const latest = newestFirst.find(({ evaluations }) => evaluations !== undefined)?.evaluations;

  // The later entry wins, so an evaluation replaces the follow-up reason.
  return new Map([...followUps, ...(latest ?? [])].map(({ code, reason }) => [code, reason]));
}

// JSON keeps a role's text, and the file names in it, from posing as another claim or field.
function claimsJson(
  claims: DebatedClaim[],
  reasons = new Map<string, string>(),
  claimReplies: ClaimReplies = {}
): string {
  return JSON.stringify(
    claims.map((claim) => ({
      code: claim.code,
      status: claim.status,
      file: claim.filePath,
      startLine: claim.startLine,
      endLine: claim.endLine,
      severity: claim.severity,
      title: claim.title,
      objection: claim.objection,
      defense: claim.defenseText,
      citation: claim.defenseCitation,
      proposedSeverity: claim.proposedSeverity,
      lastReason: reasons.get(claim.code),
      replies: claimReplies[claim.code],
    }))
  );
}

// Their texts came from a model and from PR text, so they are quoted like any other.
function oldClaimsJson(
  claims: CarriedClaim[],
  repliesByThread?: SelectedComments['repliesByThread']
): string {
  return JSON.stringify(
    claims.map((claim) => ({
      code: claim.code,
      file: claim.filePath,
      startLine: claim.startLine,
      endLine: claim.endLine,
      severity: claim.severity,
      title: claim.title,
      objection: claim.objection,
      replies: repliesByThread?.get(claim.githubThreadId),
    }))
  );
}

const listCodes = (claims: { code: string }[]) =>
  claims.map(({ code }) => code).join(', ') || 'none';

function fixOnlyNotice(asked: DebatedClaim[]): string[] {
  const fixOnly = asked.filter(({ isFixOnly }) => isFixOnly);

  return fixOnly.length > 0
    ? [`These claims are disputed only on whether they are fixed: ${listCodes(fixOnly)}`]
    : [];
}

// The labels must be literals from this file: wrap does not escape them.
function assemble(
  instructions: string[],
  pullRequest: PullRequestText,
  blocks: Record<string, string>
): string {
  const delimiters = createDelimiters();
  const quoted = {
    title: cleanText(pullRequest.prTitle, 300),
    description: cleanText(pullRequest.prBody, 10_000),
    ...blocks,
  };

  return [
    delimiters.notice,
    ...instructions,
    ...Object.entries(quoted).map(([label, text]) => delimiters.wrap(label, text)),
  ].join('\n\n');
}

export function claimsPrompt(
  pullRequest: PullRequestText,
  facts: PreflightFacts,
  diff: string,
  oldClaims: CarriedClaim[] = [],
  scope: DiffScope = {},
  selected?: Pick<SelectedComments, 'comments' | 'repliesByThread' | 'leftOut'>
): string {
  const instructions = [
    `Raise your claims against this pull request: at most ${claimLimit} claims, the most severe ones.`,
    ...diffNotice(scope),
  ];
  const blocks: Record<string, string> = { facts: JSON.stringify(facts), diff };

  if (oldClaims.length > 0) {
    instructions.push(
      `Answer each of these old claims in followUps: ${listCodes(oldClaims)}`,
      `Do not raise an old claim again as a new one. The limit of ${claimLimit} is for new claims only.`
    );
    blocks['old-claims'] = oldClaimsJson(oldClaims, selected?.repliesByThread);
  }

  if (selected && selected.comments.length > 0) {
    const refs = selected.comments.map(({ ref }) => ref).join(', ');
    instructions.push(
      `The comments block holds these comments on the pull request: ${refs}. A claim that comes from one of them names its ref in sourceComment.`
    );
    blocks.comments = JSON.stringify(selected.comments);
  }

  if (selected && selected.leftOut > 0) {
    instructions.push(`Comments left out for size: ${selected.leftOut}`);
  }

  return assemble(instructions, pullRequest, blocks);
}

export function evaluationPrompt(
  pullRequest: PullRequestText,
  claims: DebatedClaim[],
  diff: string,
  scope: DiffScope = {},
  claimReplies?: ClaimReplies
): string {
  const asked = askedClaims(claims, 'PROSECUTOR');

  return assemble(
    [
      `Evaluate the Attorney's answers. Answer these claims: ${listCodes(asked)}`,
      ...fixOnlyNotice(asked),
      ...diffNotice(scope),
    ],
    pullRequest,
    { claims: claimsJson(asked, undefined, claimReplies), diff }
  );
}

export function defensePrompt(
  pullRequest: PullRequestText,
  claims: DebatedClaim[],
  events: Turn[],
  blockOnSeverities: string[],
  claimReplies?: ClaimReplies
): string {
  const asked = askedClaims(claims, 'ATTORNEY');
  const allowed = asked.map(({ code, severity, isFixOnly }) => {
    const downgrades = isFixOnly ? [] : allowedDowngrades(severity, blockOnSeverities);
    const lower = downgrades.join(', ') || 'none';

    return `${code}: ${lower}`;
  });

  return assemble(
    [
      'Answer these claims. After each code are the severities you may propose with MITIGATED.',
      allowed.join('\n'),
      ...fixOnlyNotice(asked),
    ],
    pullRequest,
    { claims: claimsJson(asked, lastReasons(events), claimReplies) }
  );
}

export function verdictPrompt(
  pullRequest: PullRequestText,
  claims: DebatedClaim[],
  events: Turn[],
  coverage: PreflightFacts['coverage'],
  diff: string,
  scope: DiffScope = {},
  claimReplies?: ClaimReplies
): string {
  const deadlocked = askedClaims(claims, 'JUDGE');
  // A dropped claim is left out: the judge never sees it.
  const agreed = claims.filter(({ status }) => status === 'CONCEDED');
  const fixed = claims.filter(({ followUpStatus }) => followUpStatus === 'FIXED');
  const { full, partial, too_large: tooLarge, binary, ignored } = coverage;

  return assemble(
    [
      `Rule on these claims: ${listCodes(deadlocked)}`,
      ...fixOnlyNotice(deadlocked),
      `Do not rule on these agreed claims: ${listCodes(agreed)}`,
      ...(fixed.length > 0 ? [`Do not rule on these fixed claims: ${listCodes(fixed)}`] : []),
      `Changed files by how much of them is in the diff: full ${full}, partial ${partial}, too large ${tooLarge}, binary ${binary}, ignored ${ignored}`,
      ...diffNotice(scope),
    ],
    pullRequest,
    {
      'deadlocked-claims': claimsJson(deadlocked, lastReasons(events), claimReplies),
      'agreed-claims': claimsJson(agreed),
      ...(fixed.length > 0 && { 'fixed-claims': claimsJson(fixed) }),
      diff,
    }
  );
}
