import { Injectable } from '@nestjs/common';

import { PrismaService } from '#src/prisma/prisma.service.js';
import { isDropped, isStillOpen } from '#src/verdict/transitions.js';

import type { FeedbackTask } from '#src/adapters/dto/feedback-categories.js';
import type { ClaimStatus, RoleType } from '#generated/prisma/enums.js';

import type { FeedbackStatsQuery } from './stats.dto.js';

export interface FeedbackBucket {
  role: RoleType;
  task: FeedbackTask;
  category: string;
  count: number;
  share: number;
  statuses: Record<string, number>;
  finalOutcomes: {
    dropped: number;
    stillOpen: number;
    other: number;
  };
}

interface RecentFeedbackItem {
  caseId: number;
  claimId: number;
  claimCode: string;
  repo: string;
  prNumber: number;
  turn: number;
  role: RoleType;
  task: FeedbackTask;
  category: string;
  status: string;
  finalStatus: ClaimStatus;
  engine: string;
  model: string;
  createdAt: string;
}

export interface FeedbackStatsResponse {
  filters: {
    repo?: string;
    role?: RoleType;
    task?: FeedbackTask;
    since?: string;
  };
  total: number;
  cases: number;
  repos: number;
  buckets: FeedbackBucket[];
  recent: RecentFeedbackItem[];
}

const recentLimit = 25;

@Injectable()
export class StatsService {
  constructor(private readonly prisma: PrismaService) {}

  async getFeedbackStats(query: FeedbackStatsQuery): Promise<FeedbackStatsResponse> {
    const where = {
      role: query.role,
      task: query.task,
      createdAt: query.since ? { gte: new Date(query.since) } : undefined,
      case: query.repo ? { repo: query.repo } : undefined,
    };

    const rows = await this.prisma.roleFeedback.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      include: {
        case: { select: { repo: true, prNumber: true } },
        claim: { select: { code: true, status: true } },
      },
    });

    const caseIds = new Set<number>();
    const repoNames = new Set<string>();
    const taskTotals = new Map<string, number>();
    const bucketMap = new Map<
      string,
      Omit<FeedbackBucket, 'share'> & { role: RoleType; task: FeedbackTask }
    >();

    for (const row of rows) {
      caseIds.add(row.caseId);
      repoNames.add(row.case.repo);

      const task = row.task as FeedbackTask;
      const taskKey = `${row.role}:${task}`;
      taskTotals.set(taskKey, (taskTotals.get(taskKey) ?? 0) + 1);

      const bucketKey = `${taskKey}:${row.category}`;
      let bucket = bucketMap.get(bucketKey);

      if (!bucket) {
        bucket = {
          role: row.role,
          task,
          category: row.category,
          count: 0,
          statuses: {},
          finalOutcomes: { dropped: 0, stillOpen: 0, other: 0 },
        };
        bucketMap.set(bucketKey, bucket);
      }

      bucket.count += 1;
      bucket.statuses[row.status] = (bucket.statuses[row.status] ?? 0) + 1;

      if (isDropped(row.claim.status)) {
        bucket.finalOutcomes.dropped += 1;
      } else if (isStillOpen(row.claim.status)) {
        bucket.finalOutcomes.stillOpen += 1;
      } else {
        bucket.finalOutcomes.other += 1;
      }
    }

    const buckets: FeedbackBucket[] = [...bucketMap.values()]
      .map((bucket) => {
        const taskTotal = taskTotals.get(`${bucket.role}:${bucket.task}`) ?? bucket.count;

        return {
          ...bucket,
          share: Math.round((bucket.count / taskTotal) * 1000) / 10,
        };
      })
      .sort(
        (first, second) =>
          first.task.localeCompare(second.task) ||
          second.count - first.count ||
          first.category.localeCompare(second.category)
      );

    const recent: RecentFeedbackItem[] = rows.slice(0, recentLimit).map((row) => ({
      caseId: row.caseId,
      claimId: row.claimId,
      claimCode: row.claim.code,
      repo: row.case.repo,
      prNumber: row.case.prNumber,
      turn: row.turn,
      role: row.role,
      task: row.task as FeedbackTask,
      category: row.category,
      status: row.status,
      finalStatus: row.claim.status,
      engine: row.engine,
      model: row.model,
      createdAt: row.createdAt.toISOString(),
    }));

    return {
      filters: {
        ...(query.repo && { repo: query.repo }),
        ...(query.role && { role: query.role }),
        ...(query.task && { task: query.task }),
        ...(query.since && { since: query.since }),
      },
      total: rows.length,
      cases: caseIds.size,
      repos: repoNames.size,
      buckets,
      recent,
    };
  }
}
