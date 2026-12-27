import { isDropped, isStillOpen } from './transitions.js';

import type { Claim } from '#generated/prisma/client.js';

import type { CaseHistory } from './docket.service.js';

export type CarriedClaim = Pick<
  Claim,
  | 'code'
  | 'filePath'
  | 'startLine'
  | 'endLine'
  | 'subjectType'
  | 'severity'
  | 'title'
  | 'objection'
  | 'isFixOnly'
  | 'isCouncilThread'
  | 'sourceCommentUrl'
> & { githubThreadId: string; githubRootCommentId: bigint };

// Nobody saw a claim without both GitHub ids, so the prosecutor reads its code again.
const wasPosted = (claim: Claim): claim is Claim & CarriedClaim =>
  claim.githubThreadId !== null && claim.githubRootCommentId !== null;

export function carryClaims({ lastSummary, cutOff }: CaseHistory): CarriedClaim[] {
  const settled = (lastSummary?.claims ?? [])
    .filter(wasPosted)
    .filter(({ status }) => isStillOpen(status));
  const summaryThreads = new Set(lastSummary?.claims.map(({ githubThreadId }) => githubThreadId));
  // A later row replaces its thread's earlier one and keeps its place in the order.
  const newestRows = new Map(
    cutOff
      .flatMap(({ claims }) => claims)
      .filter(wasPosted)
      .map((claim) => [claim.githubThreadId, claim])
  );
  const open = [...newestRows.values()].filter(
    ({ githubThreadId, status }) => !summaryThreads.has(githubThreadId) && !isDropped(status)
  );

  return [...settled, ...open].map((claim, index) => ({
    code: `C${index + 1}`,
    filePath: claim.filePath,
    startLine: claim.startLine,
    endLine: claim.endLine,
    subjectType: claim.subjectType,
    severity: claim.severity,
    title: claim.title,
    objection: claim.objection,
    isFixOnly: index < settled.length,
    isCouncilThread: claim.isCouncilThread,
    sourceCommentUrl: claim.sourceCommentUrl,
    githubThreadId: claim.githubThreadId,
    githubRootCommentId: claim.githubRootCommentId,
  }));
}

export function unresolvedDrops(history: CaseHistory): { claimId: number; threadId: string }[] {
  // A carried thread is still an open claim, so it must not be resolved.
  const carried = new Set(carryClaims(history).map(({ githubThreadId }) => githubThreadId));

  return history.cutOff
    .flatMap(({ claims }) => claims)
    .flatMap(({ id, status, githubThreadId, isCouncilThread, isThreadResolved }) =>
      isDropped(status) &&
      isCouncilThread &&
      !isThreadResolved &&
      githubThreadId !== null &&
      !carried.has(githubThreadId)
        ? [{ claimId: id, threadId: githubThreadId }]
        : []
    );
}
