import { RetryableError } from '#src/common/retryable-error.js';
import { SEVERITIES } from '#src/config/verdict-config.dto.js';
import { parseDiff, type DiffFiles } from '#src/git/diff-lines.js';

import { allowedDowngrades } from './transitions.js';

import type { CommentSource } from './comment-budget.js';

export function checkAnsweredCodes(askedCodes: string[], answeredCodes: string[]): void {
  const asked = JSON.stringify(askedCodes.toSorted());
  const answered = JSON.stringify(answeredCodes.toSorted());

  if (asked !== answered) {
    throw new RetryableError(`asked about the codes ${asked}, answered ${answered}`);
  }
}

// SEVERITIES runs from the highest to the lowest.
const isLower = (severity: string, than: string): boolean => {
  const order: readonly string[] = SEVERITIES;

  return order.indexOf(severity) > order.indexOf(than);
};

export function checkFollowUps(
  askedClaims: { code: string; severity: string }[],
  followUps: { code: string; duplicateOf?: string }[] = []
): void {
  const askedCodes = askedClaims.map(({ code }) => code);

  checkAnsweredCodes(
    askedCodes,
    followUps.map(({ code }) => code)
  );

  const duplicates = new Set(
    followUps.filter(({ duplicateOf }) => duplicateOf !== undefined).map(({ code }) => code)
  );

  const severities = new Map(askedClaims.map(({ code, severity }) => [code, severity]));

  for (const { code, duplicateOf } of followUps) {
    if (duplicateOf === undefined) {
      continue;
    }

    const earlierCodes = askedCodes.slice(0, askedCodes.indexOf(code));

    if (!earlierCodes.includes(duplicateOf) || duplicates.has(duplicateOf)) {
      throw new RetryableError(`${code} can't be a duplicate of ${JSON.stringify(duplicateOf)}`);
    }

    if (isLower(severities.get(duplicateOf)!, severities.get(code)!)) {
      throw new RetryableError(`${code} can't be a duplicate of the less severe ${duplicateOf}`);
    }
  }
}

// GitHub refuses a comment on a file the whole diff lacks, even one the incremental diff shows.
export function checkClaimFiles(
  claims: { file: string }[],
  diffText: string,
  wholeFiles: DiffFiles
): void {
  const files = parseDiff(diffText);
  const unknown = claims.find(({ file }) => !files.has(file) || !wholeFiles.has(file));

  if (unknown) {
    throw new RetryableError(
      `a claim is on ${JSON.stringify(unknown.file)}, which is not in the diff`
    );
  }
}

export function checkClaimSources(
  claims: { file: string; sourceComment?: string }[],
  sources: ReadonlyMap<string, CommentSource>,
  wholeFiles: DiffFiles
): void {
  const usedThreadIds = new Set<string>();

  for (const { file, sourceComment } of claims) {
    if (sourceComment === undefined) {
      continue;
    }

    const source = sources.get(sourceComment);

    if (!source) {
      throw new RetryableError(`a claim is from ${JSON.stringify(sourceComment)}, an unknown ref`);
    }

    const isThreadPath = source.kind === 'thread' && source.path === file;

    if (!wholeFiles.has(file) && !isThreadPath) {
      throw new RetryableError(
        `a claim is on ${JSON.stringify(file)}, which is not in the pull request's diff`
      );
    }

    if (source.kind === 'thread') {
      if (usedThreadIds.has(source.threadId)) {
        throw new RetryableError(`two claims use the thread of ${JSON.stringify(sourceComment)}`);
      }

      usedThreadIds.add(source.threadId);
    }
  }
}

export function checkClaimLines(claims: { startLine?: number; endLine?: number }[]): void {
  for (const { startLine, endLine } of claims) {
    if (endLine !== undefined && (startLine === undefined || endLine < startLine)) {
      throw new RetryableError(`a claim has no line range from ${startLine} to ${endLine}`);
    }
  }
}

export function checkProposedSeverity(
  severity: string,
  proposedSeverity: string,
  blockOnSeverities: string[]
): void {
  if (!allowedDowngrades(severity, blockOnSeverities).includes(proposedSeverity)) {
    throw new RetryableError(
      `a ${severity} claim can't be lowered to ${JSON.stringify(proposedSeverity)}`
    );
  }
}
