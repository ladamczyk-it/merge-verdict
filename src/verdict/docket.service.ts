import { Injectable } from '@nestjs/common';

import { PrismaService } from '#src/prisma/prisma.service.js';

import type { Case, CaseEvent, Claim, Prisma } from '#generated/prisma/client.js';
import type { CaseStatus, RoleType } from '#generated/prisma/enums.js';
import type { AttorneyResponseDto } from '#src/adapters/dto/attorney-response.dto.js';
import type { JudgeVerdictDto } from '#src/adapters/dto/judge-verdict.dto.js';
import type { ProsecutorClaimsDto } from '#src/adapters/dto/prosecutor-claims.dto.js';
import type { ProsecutorEvaluationDto } from '#src/adapters/dto/prosecutor-evaluation.dto.js';
import type { ReviewEvent } from '#src/github/github.service.js';

import type { PromptComment } from './comment-budget.js';
import type { ReviewScope } from './transitions.js';

type NewClaim = Pick<
  Claim,
  'code' | 'filePath' | 'startLine' | 'endLine' | 'subjectType' | 'severity' | 'title' | 'objection'
> &
  Partial<
    Pick<
      Claim,
      | 'status'
      | 'followUpStatus'
      | 'isFixOnly'
      | 'isExistingThread'
      | 'isCourtThread'
      | 'sourceCommentUrl'
      | 'githubThreadId'
      | 'githubRootCommentId'
    >
  >;

export type LoadedCase = Case & { claims: Claim[]; events: CaseEvent[] };

export interface CaseHistory {
  lastSummary: LoadedCase | null;
  cutOff: LoadedCase[]; // oldest first
}

/** What turn 1 saves beside its answer, whichever role writes it. Older cases lack the comments. */
export interface FirstTurnExtras {
  scope?: ReviewScope;
  readComments?: Record<string, string>;
  /** By claim code. */
  claimReplies?: Record<string, PromptComment[]>;
}

export type CompletedTurn = {
  turn: number; // the number of the turn being saved, from 1
  nextRole: RoleType;
  newClaims?: readonly NewClaim[]; // turn 1
  claimCategories?: readonly { code: string; category: string }[]; // turn 1
  engine?: string;
  model?: string;
} & (
  | {
      role: 'PROSECUTOR';
      payload: (ProsecutorClaimsDto | ProsecutorEvaluationDto) & FirstTurnExtras;
    }
  | { role: 'ATTORNEY'; payload: AttorneyResponseDto }
  | { role: 'JUDGE'; payload: JudgeVerdictDto & { event: ReviewEvent } & FirstTurnExtras }
);

type CaseFailure =
  | { status: 'RETRY_WAIT'; retryCount: number; nextRetryAt: Date; lastError: string }
  | { status: 'FAILED_PERMANENT'; lastError: string };

type PullRequestEvent = Pick<
  Case,
  'repo' | 'prNumber' | 'baseRef' | 'headRef' | 'baseSha' | 'headSha' | 'prTitle' | 'prBody'
> & { prUpdatedAt: Date; installationId: bigint };

type OpenOptions = { delaySeconds?: number; isRequested?: boolean };

type OpenAnswer =
  | { caseId: number; createdAt: Date; startAfter: Date }
  | { caseId: number; hintDueAt: Date }
  | { ignored: string };

// The statuses of a case that a run has taken and is working on.
const takenStatuses: CaseStatus[] = ['IN_PROGRESS', 'AWAITING_JUDGE'];

const runningStatuses: CaseStatus[] = [...takenStatuses, 'QUEUED', 'RETRY_WAIT'];

// A case in any other status is over, and only `openCase` may change it, to set `prUpdatedAt` and
// `installationId`, and `retryCase`, to queue a failed one again.
const runningCase = (id: number) => ({ id, status: { in: runningStatuses } });

const retryableStatuses: CaseStatus[] = ['RETRY_WAIT', 'FAILED_PERMANENT'];

const statusBefore = (role: RoleType): CaseStatus =>
  role === 'JUDGE' ? 'AWAITING_JUDGE' : 'IN_PROGRESS';

const staleAfterMilliseconds = 10 * 60 * 1000;
const silentStop = 'the run stopped without recording an error';

type TakeChanges = {
  status: CaseStatus;
  startAfter?: null;
  lockedAt?: Date;
  retryCount?: number;
  lastError?: string;
};

// What taking the case writes, or `null` when it may not be taken.
const changesOnTake = (found: Case, retryLimit: number): TakeChanges | null => {
  const { status, nextRole, lockedAt, retryCount, nextRetryAt } = found;
  const now = new Date();
  const taken = { status: statusBefore(nextRole), lockedAt: now };

  if (status === 'QUEUED') {
    const isWaiting = found.startAfter !== null && found.startAfter > now;

    return isWaiting ? null : { ...taken, startAfter: null };
  }

  if (status === 'RETRY_WAIT') {
    return nextRetryAt && nextRetryAt <= now ? taken : null;
  }

  const isRunning = takenStatuses.includes(status);
  const isStale = lockedAt !== null && lockedAt.getTime() < now.getTime() - staleAfterMilliseconds;

  if (!isRunning || !isStale) {
    return null;
  }

  return retryCount < retryLimit
    ? { ...taken, retryCount: retryCount + 1, lastError: silentStop }
    : { status: 'FAILED_PERMANENT', lastError: silentStop };
};

const resolvedStatuses: Record<ReviewEvent, CaseStatus> = {
  APPROVE: 'RESOLVED_APPROVED',
  REQUEST_CHANGES: 'RESOLVED_CHANGES_REQUESTED',
  COMMENT: 'RESOLVED_COMMENTED',
};

// Over without a review.
const cutOffStatuses: CaseStatus[] = ['SUPERSEDED', 'FAILED_PERMANENT'];

// The code moved on after a verdict: no new case, only a hint, once per verdict.
const noteChange = async (
  tx: Prisma.TransactionClient,
  reviewed: Case,
  { headSha, baseRef, prUpdatedAt, installationId }: PullRequestEvent,
  dueAt: Date
): Promise<OpenAnswer> => {
  const isSameCommit = reviewed.headSha === headSha && reviewed.baseRef === baseRef;
  const hintDueAt = isSameCommit || reviewed.hintedAt ? null : dueAt;

  await tx.case.update({
    where: { id: reviewed.id },
    data: { prUpdatedAt, installationId, hintDueAt },
  });

  if (isSameCommit) {
    return { ignored: 'this commit already has a case' };
  }

  return hintDueAt
    ? { caseId: reviewed.id, hintDueAt }
    : { ignored: 'a new review starts only on request' };
};

const loadedCaseParts = {
  claims: { orderBy: { id: 'asc' } },
  events: { orderBy: { turn: 'asc' } },
} satisfies Prisma.CaseInclude;

// A commit whose case failed for good or was superseded may be reviewed again.
const matchableStatuses: CaseStatus[] = [...runningStatuses, ...Object.values(resolvedStatuses)];

const claimChanges = ({ role, payload }: CompletedTurn) => {
  if (role === 'ATTORNEY') {
    return payload.responses.map(
      ({ code, status, argument, citation, proposedSeverity, category }) => ({
        code,
        category,
        task: 'DEFENSE' as const,
        data: {
          status,
          defenseText: argument,
          // `null` clears the earlier answer's value; Prisma leaves an `undefined` field as it is.
          defenseCitation: citation ? JSON.stringify(citation) : null,
          proposedSeverity: proposedSeverity ?? null,
        },
      })
    );
  }

  if (role === 'JUDGE') {
    return payload.verdicts.map(({ code, status, rationale, category }) => ({
      code,
      category,
      task: 'VERDICT' as const,
      data: { status, judgeRationale: rationale },
    }));
  }

  // The claims of turn 1 are created, not changed.
  const evaluations = 'evaluations' in payload ? payload.evaluations : [];

  return evaluations.map(({ code, status, category }) => ({
    code,
    category,
    task: 'EVALUATION' as const,
    data: { status },
  }));
};

const verdictSourceOf = ({ role, payload }: CompletedTurn) => {
  if (role !== 'JUDGE') {
    return undefined;
  }

  return payload.verdicts.length > 0 ? 'JUDGE_RULING' : 'CONSENSUS';
};

// A DTO instance keeps its unset fields as `undefined`, and a class is not a JSON value.
const toJson = (value: object): Prisma.InputJsonValue =>
  JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;

// The commit already has a case. A request ends its wait: whoever asked has nothing more to push.
const keepCase = async (
  tx: Prisma.TransactionClient,
  { id, createdAt, status, startAfter }: Case,
  { prUpdatedAt, installationId }: PullRequestEvent,
  requestedStart: Date | null
): Promise<OpenAnswer> => {
  const isWaiting = status === 'QUEUED' && startAfter !== null;
  const newStart =
    isWaiting && requestedStart && requestedStart < startAfter ? requestedStart : null;

  await tx.case.update({
    where: { id },
    data: {
      // So that a late event from before this one cannot supersede the case.
      prUpdatedAt,
      // A reinstalled App has a new id, and the old one can no longer log in.
      installationId,
      ...(newStart && { startAfter: newStart, isRequested: true }),
    },
  });

  return newStart
    ? { caseId: id, createdAt, startAfter: newStart }
    : { ignored: 'this commit already has a case' };
};

@Injectable()
export class DocketService {
  constructor(private readonly prisma: PrismaService) {}

  async openCase(
    pullRequest: PullRequestEvent,
    { delaySeconds = 0, isRequested = false }: OpenOptions = {}
  ): Promise<OpenAnswer> {
    const { repo, prNumber, headSha, baseRef, prUpdatedAt } = pullRequest;
    const startAfter = new Date(Date.now() + delaySeconds * 1000);

    // The adapter has one connection: a query outside `tx` would join this transaction.
    return this.prisma.$transaction(async (tx) => {
      const later = await tx.case.findFirst({
        where: { repo, prNumber, prUpdatedAt: { gt: prUpdatedAt } },
      });

      if (later) {
        return { ignored: 'a newer event of this pull request was already handled' };
      }

      const newest = await tx.case.findFirst({
        where: { repo, prNumber },
        orderBy: { id: 'desc' },
      });
      const isRunning = newest !== null && runningStatuses.includes(newest.status);
      // A newer case is the only other thing that supersedes, so a superseded newest one was cut off
      // by a push or a draft before its webhook got here: it is still owed a review.
      const isUnfinished = isRunning || newest?.status === 'SUPERSEDED';

      if (!isRequested && newest && !isUnfinished) {
        const reviewed = await tx.case.findFirst({
          where: { repo, prNumber, status: { in: Object.values(resolvedStatuses) } },
          orderBy: { id: 'desc' },
        });

        if (reviewed) {
          return noteChange(tx, reviewed, pullRequest, startAfter);
        }
      }

      const isSameCommit = newest?.headSha === headSha && newest.baseRef === baseRef;
      // A request reviews a commit again, but not while a review of it is waiting or running.
      const canMatch = isRequested
        ? isRunning
        : newest !== null && matchableStatuses.includes(newest.status);
      const match = isSameCommit && canMatch ? newest : null;

      await tx.case.updateMany({
        where: { repo, prNumber, status: { in: runningStatuses }, id: { not: match?.id } },
        data: { status: 'SUPERSEDED' },
      });

      if (match) {
        return keepCase(tx, match, pullRequest, isRequested ? startAfter : null);
      }

      await tx.case.updateMany({ where: { repo, prNumber }, data: { hintDueAt: null } });

      const { id, createdAt } = await tx.case.create({
        data: {
          ...pullRequest,
          startAfter,
          isRequested: isRequested || (isUnfinished && newest.isRequested),
        },
      });

      return { caseId: id, createdAt, startAfter };
    });
  }

  /** Whether the last review of the pull request was asked for by comment. */
  async wasRequested(repo: string, prNumber: number): Promise<boolean> {
    const newest = await this.prisma.case.findFirst({
      where: { repo, prNumber },
      orderBy: { id: 'desc' },
    });

    return newest?.isRequested ?? false;
  }

  /** `false` when the hint is not due, or somebody else took it. */
  async takeHint(caseId: number): Promise<boolean> {
    const now = new Date();
    const { count } = await this.prisma.case.updateMany({
      where: { id: caseId, hintedAt: null, hintDueAt: { lte: now } },
      data: { hintedAt: now, hintDueAt: null },
    });

    return count > 0;
  }

  /** So that the next change tries again. */
  async releaseHint(caseId: number): Promise<void> {
    await this.prisma.case.update({ where: { id: caseId }, data: { hintedAt: null } });
  }

  async dueHintIds(): Promise<number[]> {
    const due = await this.prisma.case.findMany({
      where: { hintedAt: null, hintDueAt: { lte: new Date() } },
      select: { id: true },
      orderBy: { id: 'asc' },
    });

    return due.map(({ id }) => id);
  }

  async retryCase(caseId: number): Promise<{ caseId: number } | { refused: string } | null> {
    // The adapter has one connection: a query outside `tx` would join this transaction.
    return this.prisma.$transaction(async (tx) => {
      const found = await tx.case.findUnique({ where: { id: caseId } });

      if (!found) {
        return null;
      }

      if (!retryableStatuses.includes(found.status)) {
        return {
          refused: `case ${caseId} is ${found.status}; only RETRY_WAIT and FAILED_PERMANENT cases can be retried`,
        };
      }

      // A case that failed for good is not superseded, so its verdict could follow a newer one.
      const newest = await tx.case.findFirstOrThrow({
        where: { repo: found.repo, prNumber: found.prNumber },
        orderBy: { id: 'desc' },
      });

      if (newest.id > caseId) {
        return {
          refused: `case ${caseId} is not the newest of its pull request; case ${newest.id} is`,
        };
      }

      // `takeCase` runs outside a transaction, so its write can land between the read and this one.
      const { count } = await tx.case.updateMany({
        where: { id: caseId, status: { in: retryableStatuses } },
        data: {
          status: 'QUEUED',
          retryCount: 0,
          nextRetryAt: null,
          startAfter: null,
          lastError: null,
          lockedAt: null,
        },
      });

      return count > 0
        ? { caseId }
        : { refused: `case ${caseId} changed while it was being retried` };
    });
  }

  load(caseId: number): Promise<LoadedCase | null> {
    return this.prisma.case.findUnique({
      where: { id: caseId },
      include: loadedCaseParts,
    });
  }

  async loadHistory({
    id,
    repo,
    prNumber,
  }: Pick<Case, 'id' | 'repo' | 'prNumber'>): Promise<CaseHistory> {
    const finished = await this.prisma.case.findMany({
      where: {
        repo,
        prNumber,
        id: { lt: id },
        status: { in: [...Object.values(resolvedStatuses), ...cutOffStatuses] },
      },
      include: loadedCaseParts,
      orderBy: { id: 'asc' },
    });
    const summaryIndex = finished.findLastIndex(({ status }) => !cutOffStatuses.includes(status));

    // Without a summary the index is -1, so every case found was cut off.
    return {
      lastSummary: finished[summaryIndex] ?? null,
      cutOff: finished.slice(summaryIndex + 1),
    };
  }

  listCases({
    repo,
    status,
    limit,
    before,
  }: {
    repo?: string;
    status?: CaseStatus;
    limit: number;
    before?: number;
  }): Promise<Omit<Case, 'prBody'>[]> {
    return this.prisma.case.findMany({
      where: { repo, status, id: { lt: before } },
      omit: { prBody: true },
      orderBy: { id: 'desc' },
      take: limit,
    });
  }

  async renewLock(caseId: number, nextRole: RoleType): Promise<boolean> {
    const { count } = await this.prisma.case.updateMany({
      where: runningCase(caseId),
      data: { nextRole, status: statusBefore(nextRole), lockedAt: new Date() },
    });

    return count > 0;
  }

  async supersedeCase(caseId: number, prUpdatedAt: Date | null): Promise<boolean> {
    const { count } = await this.prisma.case.updateMany({
      where: { ...runningCase(caseId), prUpdatedAt },
      data: { status: 'SUPERSEDED' },
    });

    return count > 0;
  }

  async dueCaseIds(): Promise<number[]> {
    const now = new Date();
    const staleBefore = new Date(now.getTime() - staleAfterMilliseconds);
    const due = await this.prisma.case.findMany({
      where: {
        OR: [
          { status: 'RETRY_WAIT', nextRetryAt: { lte: now } },
          { status: { in: takenStatuses }, lockedAt: { lt: staleBefore } },
          { status: 'QUEUED', OR: [{ startAfter: null }, { startAfter: { lte: now } }] },
        ],
      },
      select: { id: true },
      orderBy: { id: 'asc' },
    });

    return due.map(({ id }) => id);
  }

  async takeCase(
    caseId: number,
    retryLimit: number
  ): Promise<(Pick<Case, 'status' | 'retryCount'> & { isOpenerDue?: true }) | null> {
    const found = await this.prisma.case.findUnique({ where: { id: caseId } });
    const changes = found && changesOnTake(found, retryLimit);

    if (!changes) {
      return null;
    }

    const { status, lockedAt, retryCount } = found;
    // The values just read must still hold, or another worker got here first.
    const { count } = await this.prisma.case.updateMany({
      where: { id: caseId, status, lockedAt, retryCount },
      data: changes,
    });

    if (count === 0) {
      return null;
    }

    return {
      status: changes.status,
      retryCount: changes.retryCount ?? retryCount,
      ...(found.status === 'QUEUED' && found.startAfter && { isOpenerDue: true as const }),
    };
  }

  async saveFailure(
    caseId: number,
    takenRetryCount: number,
    failure: CaseFailure
  ): Promise<boolean> {
    const { count } = await this.prisma.case.updateMany({
      where: {
        id: caseId,
        retryCount: takenRetryCount,
        status: { in: takenStatuses },
      },
      data: { ...failure, lastError: failure.lastError.slice(0, 1000) },
    });

    return count > 0;
  }

  async closeCase(caseId: number, event: ReviewEvent, reviewId: bigint): Promise<boolean> {
    const { count } = await this.prisma.case.updateMany({
      where: runningCase(caseId),
      data: {
        status: resolvedStatuses[event],
        githubReviewId: reviewId,
        resolvedAt: new Date(),
        lastError: null,
      },
    });

    return count > 0;
  }

  async saveThread(
    claimId: number,
    { rootCommentId, threadId }: { rootCommentId: bigint; threadId: string }
  ): Promise<void> {
    await this.prisma.claim.update({
      where: { id: claimId },
      data: { githubRootCommentId: rootCommentId, githubThreadId: threadId },
    });
  }

  async markThreadResolved(claimId: number): Promise<void> {
    await this.prisma.claim.update({ where: { id: claimId }, data: { isThreadResolved: true } });
  }

  async saveTurn(caseId: number, completed: CompletedTurn): Promise<boolean> {
    const {
      turn,
      role,
      nextRole,
      payload,
      newClaims = [],
      claimCategories = [],
      engine,
      model,
    } = completed;

    // The adapter has one connection: a query outside `tx` would join this transaction.
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.case.updateMany({
        where: { ...runningCase(caseId), currentTurn: turn - 1 },
        data: {
          currentTurn: turn,
          nextRole,
          status: statusBefore(nextRole),
          lockedAt: new Date(),
          verdictSource: verdictSourceOf(completed),
        },
      });

      // Nothing is written yet, so there is nothing to roll back.
      if (count === 0) {
        return false;
      }

      await tx.claim.createMany({ data: newClaims.map((claim) => ({ ...claim, caseId })) });

      const feedbackRows: Prisma.RoleFeedbackCreateManyInput[] = [];

      if (engine && model && claimCategories.length > 0) {
        const categoryByCode = new Map(
          claimCategories.map(({ code, category }) => [code, category])
        );
        const created = await tx.claim.findMany({
          where: { caseId, code: { in: claimCategories.map(({ code }) => code) } },
          select: { id: true, code: true, status: true },
        });

        for (const claim of created) {
          const category = categoryByCode.get(claim.code);

          if (category) {
            feedbackRows.push({
              caseId,
              claimId: claim.id,
              turn,
              role,
              task: 'CLAIMS',
              status: claim.status,
              category,
              engine,
              model,
            });
          }
        }
      }

      for (const { code, category, task, data } of claimChanges(completed)) {
        const updated = await tx.claim.update({ where: { caseId_code: { caseId, code } }, data });

        if (engine && model && category) {
          feedbackRows.push({
            caseId,
            claimId: updated.id,
            turn,
            role,
            task,
            status: updated.status,
            category,
            engine,
            model,
          });
        }
      }

      if (feedbackRows.length > 0) {
        await tx.roleFeedback.createMany({ data: feedbackRows });
      }

      await tx.caseEvent.create({ data: { caseId, turn, role, payload: toJson(payload) } });

      return true;
    });
  }
}
