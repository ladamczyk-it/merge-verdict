import { SEVERITIES } from '#src/config/verdict-config.dto.js';
import { canAnchor, type parseDiff } from '#src/git/diff-lines.js';

import { checkClaimSources } from './check-answer.js';
import { claimLimit } from './transitions.js';

import type { ClaimStatus, FollowUpStatus } from '#generated/prisma/enums.js';
import type { ProsecutorClaimsDto } from '#src/adapters/dto/prosecutor-claims.dto.js';

import type { CarriedClaim } from './carried-claims.js';
import type { CommentSource, SelectedComments } from './comment-budget.js';
import type { CompletedTurn, FirstTurnExtras } from './docket.service.js';

type NewRow = NonNullable<CompletedTurn['newClaims']>[number] & { status: ClaimStatus };

const threadIdOf = (source?: CommentSource) =>
  source?.kind === 'thread' ? source.threadId : undefined;

// The table "Comments as claims": what a claim's source makes of its row.
function sourceFields(source?: CommentSource) {
  if (source?.kind !== 'thread') {
    return {
      isExistingThread: false,
      isCourtThread: true,
      sourceCommentUrl: source?.url ?? null,
    };
  }

  return {
    isExistingThread: true,
    // A court thread that is not carried was dropped earlier.
    isCourtThread: source.isCourtThread,
    sourceCommentUrl: null,
    githubThreadId: source.threadId,
    githubRootCommentId: source.rootCommentId,
  };
}

const severityRank = (severity: string): number =>
  (SEVERITIES as readonly string[]).indexOf(severity);

const isSettled = (answer: FollowUpStatus) => answer === 'FIXED' || answer === 'DUPLICATE';

/** The rows of turn 1. `followUps` must have passed `checkFollowUps` for `oldClaims`. */
export function firstTurnRows(
  { claims, followUps = [] }: ProsecutorClaimsDto,
  oldClaims: CarriedClaim[],
  diffFiles: ReturnType<typeof parseDiff>,
  { repliesByThread, sources }: Pick<SelectedComments, 'repliesByThread' | 'sources'>
): {
  newClaims: NewRow[];
  claimCategories: { code: string; category: string }[];
  droppedSeverities: string[];
  commentsNotTakenUp: number;
  claimReplies: NonNullable<FirstTurnExtras['claimReplies']>;
} {
  const answers = new Map(followUps.map(({ code, status }) => [code, status]));
  // An old claim keeps its saved lines: they are never anchored again.
  const oldRows = oldClaims.map((claim) => {
    const followUpStatus = answers.get(claim.code)!;
    const status = isSettled(followUpStatus) ? ('DISMISSED' as const) : ('OPEN' as const);

    // A person's reply reopens the whole debate; a bot's changes nothing.
    const isDisputedByPerson = repliesByThread
      .get(claim.githubThreadId)
      ?.some(({ isBot }) => !isBot);
    const isFixOnly = claim.isFixOnly && !isDisputedByPerson;

    return { ...claim, status, followUpStatus, isFixOnly, isExistingThread: true };
  });
  const sorted = claims.toSorted(
    (first, second) => severityRank(first.severity) - severityRank(second.severity)
  );
  const kept = sorted.slice(0, claimLimit);
  // The kept claims only: a cut one takes no thread.
  checkClaimSources(kept, sources, diffFiles);
  const newRows = kept.map((claim, index) => {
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
      ...sourceFields(sources.get(claim.sourceComment ?? '')),
    };
  });

  const namedRefs = new Set(kept.map(({ sourceComment }) => sourceComment));
  // A claim takes up every comment of the thread it names.
  const namedThreadIds = new Set(
    [...namedRefs].flatMap((ref) => threadIdOf(sources.get(ref ?? '')) ?? [])
  );
  const notTakenUp = [...sources].filter(
    ([ref, source]) => !namedRefs.has(ref) && !namedThreadIds.has(threadIdOf(source) ?? '')
  );

  return {
    newClaims: [...oldRows, ...newRows],
    claimCategories: kept.map((claim, index) => ({
      code: `C${oldClaims.length + index + 1}`,
      category: claim.category,
    })),
    commentsNotTakenUp: notTakenUp.length,
    droppedSeverities: sorted.slice(claimLimit).map(({ severity }) => severity),
    claimReplies: Object.fromEntries(
      oldClaims.flatMap(({ code, githubThreadId }) => {
        const replies = repliesByThread.get(githubThreadId);

        return replies ? [[code, replies]] : [];
      })
    ),
  };
}
