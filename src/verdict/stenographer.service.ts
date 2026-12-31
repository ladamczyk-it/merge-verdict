import { Injectable, Logger } from '@nestjs/common';

import { GitHubError } from '#src/github/github-error.js';
import { GitHubService } from '#src/github/github.service.js';

import { isReviewCommand } from './comments.js';
import { findSuggestions } from './suggestions.js';
import { cleanText } from './untrusted-text.js';

import type { Suggestion } from './suggestions.js';
import type { PullRequestRef } from '#src/github/github.service.js';
import type {
  CommentThread,
  ListedComment,
  SubmittedReview,
} from '#src/github/pull-request-comments.js';

export interface CommentRecord {
  id: bigint;
  author: { login: string; isBot: boolean };
  createdAt: string;
  updatedAt: string;
  text: string;
}

interface Lines {
  startLine: number;
  endLine: number;
}

export interface ThreadRecords {
  /** `Claim.githubThreadId`. */
  threadId: string;
  /** `Claim.githubRootCommentId`: the first comment, whoever wrote it. */
  rootCommentId: bigint;
  isStartedByCourt: boolean;
  isResolved: boolean;
  resolvedBy: string | null;
  isOutdated: boolean;
  /** Untrusted and not cleaned, so that it matches the diff. */
  path: string;
  subjectType: CommentThread['subjectType'];
  side: CommentThread['diffSide'];
  /** Where it is now. */
  lines: Lines | null;
  /** Where it was written. */
  originalLines: Lines | null;
  originalCommit: string | null;
  records: (CommentRecord & { suggestions: Suggestion[] })[];
}

export interface PullRequestRecords {
  threads: ThreadRecords[];
  mainThread: CommentRecord[];
  reviews: (CommentRecord & { state: SubmittedReview['state']; commit: string | null })[];
}

const linesOf = (endLine: number | null, startLine: number | null): Lines | null =>
  endLine === null ? null : { startLine: startLine ?? endLine, endLine };

/** `undefined`: the comment is left out. */
const acceptedRecordOf = async (
  comment: ListedComment,
  hasAccess: (login: string) => Promise<boolean>
): Promise<CommentRecord | undefined> => {
  const { author, isMinimized } = comment;

  if (isMinimized || !author) {
    return undefined;
  }

  const isBot = author.__typename === 'Bot';
  const isAccepted = isBot || (author.__typename === 'User' && (await hasAccess(author.login)));

  if (!isAccepted) {
    return undefined;
  }

  return {
    id: BigInt(comment.fullDatabaseId),
    author: { login: author.login, isBot },
    createdAt: comment.createdAt,
    updatedAt: comment.updatedAt,
    text: cleanText(comment.body, 10_000),
  };
};

type RecordOfOthers = (comment: ListedComment) => Promise<CommentRecord | undefined>;

/** `undefined`: the thread is not returned. */
const threadRecordsOf = async (
  thread: CommentThread,
  recordOfOthers: RecordOfOthers
): Promise<ThreadRecords | undefined> => {
  const [first] = thread.comments;

  if (!first) {
    return undefined;
  }

  // A suggestion replaces lines of the new file.
  const canSuggest =
    thread.subjectType === 'LINE' && thread.diffSide === 'RIGHT' && thread.startDiffSide !== 'LEFT';
  const records: ThreadRecords['records'] = [];

  for (const comment of thread.comments) {
    const record = await recordOfOthers(comment);

    if (record) {
      records.push({ ...record, suggestions: canSuggest ? findSuggestions(comment.body) : [] });
    }
  }

  const isStartedByCourt = first.viewerDidAuthor;

  if (!isStartedByCourt && records.length === 0) {
    return undefined;
  }

  return {
    threadId: thread.id,
    rootCommentId: BigInt(first.fullDatabaseId),
    isStartedByCourt,
    isResolved: thread.isResolved,
    resolvedBy: thread.resolvedBy?.login ?? null,
    isOutdated: thread.isOutdated,
    path: thread.path,
    subjectType: thread.subjectType,
    side: thread.diffSide,
    lines: linesOf(thread.line, thread.startLine),
    originalLines: linesOf(thread.originalLine, thread.originalStartLine),
    originalCommit: first.originalCommit?.oid ?? null,
    records,
  };
};

@Injectable()
export class StenographerService {
  private readonly logger = new Logger(StenographerService.name);

  constructor(private readonly github: GitHubService) {}

  async read(pullRequest: PullRequestRef): Promise<PullRequestRecords> {
    const { threads, mainThread, reviews } = await this.github.readComments(pullRequest);
    const hasAccess = this.accessCheck(pullRequest);
    let leftOut = 0;
    const recordOfOthers: RecordOfOthers = async (comment) => {
      if (comment.viewerDidAuthor) {
        return undefined;
      }

      const record = await acceptedRecordOf(comment, hasAccess);

      if (!record) {
        leftOut++;
      }

      return record;
    };
    const result: PullRequestRecords = { threads: [], mainThread: [], reviews: [] };

    for (const thread of threads) {
      const threadRecords = await threadRecordsOf(thread, recordOfOthers);

      if (threadRecords) {
        result.threads.push(threadRecords);
      }
    }

    for (const comment of mainThread) {
      // A request for a review, not something said to the court.
      if (isReviewCommand(comment.body)) {
        continue;
      }

      const record = await recordOfOthers(comment);

      if (record) {
        result.mainThread.push(record);
      }
    }

    for (const review of reviews) {
      // A review without text says nothing: it is neither a record nor left out.
      const record = review.body.trim() === '' ? undefined : await recordOfOthers(review);

      if (record) {
        result.reviews.push({ ...record, state: review.state, commit: review.commit?.oid ?? null });
      }
    }

    if (leftOut > 0) {
      this.logger.log(`${pullRequest.repo}#${pullRequest.prNumber}: left out ${leftOut} comments`);
    }

    return result;
  }

  // Asks once for each login.
  private accessCheck({
    repo,
    installationId,
  }: Omit<PullRequestRef, 'prNumber'>): (login: string) => Promise<boolean> {
    const access = new Map<string, boolean>();

    return async (login) => {
      const isAllowed =
        access.get(login) ??
        (await this.github.hasWriteAccess(repo, login, installationId).catch((error: unknown) => {
          // GitHub does not know the user.
          if (error instanceof GitHubError && error.reason === 'missing') {
            return false;
          }

          throw error;
        }));
      access.set(login, isAllowed);

      return isAllowed;
    };
  }
}
