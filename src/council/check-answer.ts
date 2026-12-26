import { RetryableError } from '#src/common/retryable-error.js';
import { parseDiff, type DiffFiles } from '#src/git/diff-lines.js';

import { allowedDowngrades } from './transitions.js';

export function checkAnsweredCodes(askedCodes: string[], answeredCodes: string[]): void {
  const asked = JSON.stringify(askedCodes.toSorted());
  const answered = JSON.stringify(answeredCodes.toSorted());

  if (asked !== answered) {
    throw new RetryableError(`asked about the codes ${asked}, answered ${answered}`);
  }
}

export function checkFollowUps(
  askedCodes: string[],
  followUps: { code: string; duplicateOf?: string }[] = []
): void {
  checkAnsweredCodes(
    askedCodes,
    followUps.map(({ code }) => code)
  );

  const duplicates = new Set(
    followUps.filter(({ duplicateOf }) => duplicateOf !== undefined).map(({ code }) => code)
  );

  for (const { code, duplicateOf } of followUps) {
    if (duplicateOf === undefined) {
      continue;
    }

    const earlierCodes = askedCodes.slice(0, askedCodes.indexOf(code));

    if (!earlierCodes.includes(duplicateOf) || duplicates.has(duplicateOf)) {
      throw new RetryableError(`${code} can't be a duplicate of ${JSON.stringify(duplicateOf)}`);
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
