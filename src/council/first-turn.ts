import { SEVERITIES } from '#src/config/council-config.dto.js';
import { canAnchor, type parseDiff } from '#src/git/diff-lines.js';

import { claimLimit } from './transitions.js';

import type { ClaimStatus, FollowUpStatus } from '#generated/prisma/enums.js';
import type { ProsecutorClaimsDto } from '#src/adapters/dto/prosecutor-claims.dto.js';

import type { CarriedClaim } from './carried-claims.js';
import type { CompletedTurn } from './docket.service.js';

type NewRow = NonNullable<CompletedTurn['newClaims']>[number] & { status: ClaimStatus };

const severityRank = (severity: string): number =>
  (SEVERITIES as readonly string[]).indexOf(severity);

const isSettled = (answer: FollowUpStatus) => answer === 'FIXED' || answer === 'DUPLICATE';

/** The rows of turn 1. `followUps` must have passed `checkFollowUps` for `oldClaims`. */
export function firstTurnRows(
  { claims, followUps = [] }: ProsecutorClaimsDto,
  oldClaims: CarriedClaim[],
  diffFiles: ReturnType<typeof parseDiff>
): { newClaims: NewRow[]; droppedSeverities: string[] } {
  const answers = new Map(followUps.map(({ code, status }) => [code, status]));
  // An old claim keeps its saved lines: they are never anchored again.
  const oldRows = oldClaims.map((claim) => {
    const followUpStatus = answers.get(claim.code)!;
    const status = isSettled(followUpStatus) ? ('DISMISSED' as const) : ('OPEN' as const);

    return { ...claim, status, followUpStatus, isExistingThread: true };
  });
  const sorted = claims.toSorted(
    (first, second) => severityRank(first.severity) - severityRank(second.severity)
  );
  const newRows = sorted.slice(0, claimLimit).map((claim, index) => {
    const startLine = claim.startLine ?? null;
    const endLine = claim.endLine ?? startLine;

    return {
      code: `C${oldClaims.length + index + 1}`,
      status: 'OPEN' as const,
      filePath: claim.file,
      startLine,
      endLine,
      subjectType:
        startLine !== null && canAnchor(diffFiles, claim.file, startLine, endLine ?? startLine)
          ? 'line'
          : 'file',
      severity: claim.severity,
      title: claim.title,
      objection: claim.objection,
    };
  });

  return {
    newClaims: [...oldRows, ...newRows],
    droppedSeverities: sorted.slice(claimLimit).map(({ severity }) => severity),
  };
}
