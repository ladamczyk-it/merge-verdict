import { Injectable, Logger } from '@nestjs/common';
import { Octokit } from '@octokit/rest';

import { RetryableError } from '#src/common/retryable-error.js';

import { buildBody, roleLabels } from './comment-body.js';
import { GitHubInstallations } from './create-octokit.js';
import { GitHubError, toCouncilError } from './github-error.js';
import {
  commentThreadsQuery,
  mainThreadQuery,
  moreThreadCommentsQuery,
  pageFields,
  submittedReviewsQuery,
} from './pull-request-comments.js';

import type {
  CommentThread,
  ListedComment,
  PullRequestComments,
  SubmittedReview,
  ThreadComment,
} from './pull-request-comments.js';
import type { Case, Claim } from '#generated/prisma/client.js';

type CouncilCase = Pick<
  Case,
  'id' | 'createdAt' | 'repo' | 'prNumber' | 'headSha' | 'installationId'
>;
type PullRequestRef = Pick<CouncilCase, 'repo' | 'prNumber' | 'installationId'>;
type Anchor =
  | { type: 'line'; path: string; startLine: number; endLine: number }
  | { type: 'file'; path: string };

// REST calls the repository `repo`; the GraphQL queries here call it `name`.
const pullRequestParameters = ({ repo, prNumber }: Pick<CouncilCase, 'repo' | 'prNumber'>) => {
  const [owner, repoName] = repo.split('/');

  return { owner, repo: repoName, pull_number: prNumber };
};

const lineFields = ({ startLine, endLine }: Extract<Anchor, { type: 'line' }>) => ({
  ...(startLine !== endLine && { start_line: startLine, start_side: 'RIGHT' as const }),
  line: endLine,
  side: 'RIGHT' as const,
});

interface AuthoredBody {
  fullDatabaseId: string;
  body: string;
  viewerDidAuthor: boolean;
}

interface Page<Node> {
  pageInfo: { hasNextPage: boolean; endCursor: string };
  nodes: Node[];
}

type PullRequestPage<Field extends string, Node> = {
  repository?: { pullRequest?: Partial<Record<Field, Page<Node>>> };
};

type ListedCommentThread = Omit<CommentThread, 'comments'> & { comments: Page<ThreadComment> };

interface ListedThread {
  id: string;
  comments: Page<AuthoredBody>;
}

const authoredBodyFields = `${pageFields}
  nodes { fullDatabaseId body viewerDidAuthor }`;

const threadsQuery = `query ($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $cursor) {
        ${pageFields}
        nodes { id comments(first: 100) { ${authoredBodyFields} } }
      }
    }
  }
}`;

const commentsQuery = `query ($threadId: ID!, $cursor: String) {
  node(id: $threadId) {
    ... on PullRequestReviewThread { comments(first: 100, after: $cursor) { ${authoredBodyFields} } }
  }
}`;

const reviewsQuery = `query ($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      viewerDidAuthor
      reviews(first: 100, after: $cursor) { ${authoredBodyFields} }
    }
  }
}`;

const dismissableReviewsQuery = `query ($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviews(first: 100, after: $cursor) { ${pageFields} nodes { id viewerDidAuthor state } }
    }
  }
}`;

const pullRequestStateQuery = `query ($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) { isDraft headRefOid updatedAt }
  }
}`;

const dismissMutation = `mutation ($reviewId: ID!, $message: String!) {
  dismissPullRequestReview(input: { pullRequestReviewId: $reviewId, message: $message }) {
    pullRequestReview { id }
  }
}`;

type DismissableReview = Pick<SubmittedReview, 'state'> & { id: string; viewerDidAuthor: boolean };

type ThreadClaim = Pick<
  Claim,
  'code' | 'severity' | 'title' | 'objection' | 'startLine' | 'endLine'
>;

type ReplyClaim = Pick<Claim, 'code' | 'githubRootCommentId' | 'githubThreadId'>;

export type ReviewEvent = 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT';

// Only a file comment needs it: a line comment shows its lines by itself.
const lineNote = (anchor: Anchor, { startLine, endLine }: ThreadClaim): string[] => {
  if (anchor.type === 'line' || startLine === null) {
    return [];
  }

  const lastLine = endLine ?? startLine;

  return [startLine === lastLine ? `Line ${startLine}` : `Lines ${startLine}-${lastLine}`];
};

const markerFor = ({ id, createdAt }: CouncilCase, code: string, turn: number): string =>
  `<!-- pr-council:case=${id}-${createdAt.getTime()}:claim=${code}:turn=${turn} -->`;

type ReviewPurpose = 'final' | 'unreviewable';

const reviewMarkerFor = (
  { id, createdAt }: Pick<CouncilCase, 'id' | 'createdAt'>,
  purpose: ReviewPurpose | 'opener'
): string => `<!-- pr-council:case=${id}-${createdAt.getTime()}:${purpose} -->`;

const isMarked =
  (marker: string) =>
  ({ viewerDidAuthor, body }: AuthoredBody): boolean =>
    viewerDidAuthor && body.trimEnd().split('\n').at(-1) === marker;

const isComment =
  (commentId: bigint | null) =>
  ({ fullDatabaseId }: AuthoredBody): boolean =>
    BigInt(fullDatabaseId) === commentId;

interface OpenedThread {
  rootCommentId: bigint;
  threadId: string;
}

@Injectable()
export class GitHubService {
  private readonly logger = new Logger(GitHubService.name);

  constructor(private readonly installations: GitHubInstallations) {}

  isListedInstallation(installationId: bigint): boolean {
    return this.installations.has(installationId);
  }

  async openThread(
    councilCase: CouncilCase,
    claim: ThreadClaim,
    anchor: Anchor
  ): Promise<OpenedThread> {
    const octokit = this.installations.for(councilCase.installationId);
    const marker = markerFor(councilCase, claim.code, 1);
    const title = `**${claim.code} (${claim.severity}): ${claim.title.replace(/\s+/g, ' ')}**`;
    const post = (at: Anchor) =>
      this.postComment(
        octokit,
        councilCase,
        at,
        buildBody(
          [roleLabels.PROSECUTOR, title, ...lineNote(at, claim), claim.objection].join('\n\n'),
          marker
        )
      );

    const existing = await this.findMarked(octokit, councilCase, marker);

    if (existing) {
      return existing;
    }

    try {
      await post(anchor);
    } catch (error) {
      const isRefusedAnchor = error instanceof GitHubError && error.reason === 'invalid';

      if (!isRefusedAnchor || anchor.type !== 'line') {
        throw error;
      }

      this.logger.warn(`${error.message}; posting ${claim.code} on the file instead`);
      await post({ type: 'file', path: anchor.path });
    }

    const posted = await this.findMarked(octokit, councilCase, marker);

    if (!posted) {
      throw new RetryableError('the new review comment is not listed yet');
    }

    return posted;
  }

  async reply(
    councilCase: CouncilCase,
    claim: ReplyClaim,
    turn: number,
    body: string
  ): Promise<void> {
    const octokit = this.installations.for(councilCase.installationId);

    if (claim.githubRootCommentId === null || claim.githubThreadId === null) {
      throw new Error(`claim ${claim.code} has no review thread`);
    }

    const marker = markerFor(councilCase, claim.code, turn);

    const thread = await this.threadWithRoot(octokit, councilCase, claim);

    if (!thread) {
      this.warnDeleted(claim.code);
      return;
    }

    if (thread.comments.some(isMarked(marker))) {
      return;
    }

    let id: number | undefined;

    try {
      const { data } = await octokit.rest.pulls.createReplyForReviewComment({
        ...pullRequestParameters(councilCase),
        comment_id: Number(claim.githubRootCommentId),
        body: buildBody(body, marker),
      });
      ({ id } = data);
    } catch (error) {
      const failure = toCouncilError('post reply', error);
      const isMissing = failure instanceof GitHubError && failure.reason === 'missing';

      if (!isMissing || (await this.threadWithRoot(octokit, councilCase, claim))) {
        throw failure;
      }

      this.warnDeleted(claim.code);
      return;
    }

    if (!id) {
      throw new RetryableError('post reply returned no comment id');
    }
  }

  async submitReview(
    councilCase: CouncilCase,
    event: ReviewEvent,
    body: string,
    purpose: ReviewPurpose = 'final'
  ): Promise<bigint> {
    const octokit = this.installations.for(councilCase.installationId);
    const marker = reviewMarkerFor(councilCase, purpose);

    const before = await this.readReviewState(octokit, councilCase, marker);

    if (before.markedReviewId !== undefined) {
      return before.markedReviewId;
    }

    let id: number | undefined;

    try {
      const { data } = await octokit.rest.pulls.createReview({
        ...pullRequestParameters(councilCase),
        commit_id: councilCase.headSha,
        // GitHub refuses the other two from the pull request's author.
        event: before.isOwnPullRequest ? 'COMMENT' : event,
        body: buildBody(body, marker),
      });
      ({ id } = data);
    } catch (error) {
      throw toCouncilError('post review', error);
    }

    if (!id) {
      throw new RetryableError('post review returned no review id');
    }

    // The listing gives the exact id: a JSON number rounds a large one.
    const { markedReviewId } = await this.readReviewState(octokit, councilCase, marker);

    if (markedReviewId === undefined) {
      throw new RetryableError('the new review is not listed yet');
    }

    return markedReviewId;
  }

  async postOpener(
    councilCase: Pick<CouncilCase, 'id' | 'createdAt' | 'repo' | 'prNumber' | 'installationId'>,
    body: string
  ): Promise<void> {
    const octokit = this.installations.for(councilCase.installationId);
    const marker = reviewMarkerFor(councilCase, 'opener');
    const { owner, repo, pull_number: issue_number } = pullRequestParameters(councilCase);

    try {
      await octokit.rest.issues.createComment({
        owner,
        repo,
        issue_number,
        body: buildBody(body, marker),
      });
    } catch (error) {
      throw toCouncilError('post opener comment', error);
    }
  }

  async readComments(pullRequest: PullRequestRef): Promise<PullRequestComments> {
    const octokit = this.installations.for(pullRequest.installationId);
    const { owner, repo: name, pull_number: number } = pullRequestParameters(pullRequest);
    const variables = { owner, name, number };
    const listedThreads = await this.listAllPages<
      ListedCommentThread,
      PullRequestPage<'reviewThreads', ListedCommentThread>
    >(
      octokit,
      'list comment threads',
      commentThreadsQuery,
      variables,
      (data) => data?.repository?.pullRequest?.reviewThreads
    );
    const threads: CommentThread[] = [];

    for (const thread of listedThreads) {
      const comments = await this.allComments(
        octokit,
        'list more thread comments',
        moreThreadCommentsQuery,
        thread.id,
        thread.comments
      );
      threads.push({ ...thread, comments });
    }

    const mainThread = await this.listAllPages<
      ListedComment,
      PullRequestPage<'comments', ListedComment>
    >(
      octokit,
      'list main comments',
      mainThreadQuery,
      variables,
      (data) => data?.repository?.pullRequest?.comments
    );
    const reviews = await this.listAllPages<
      SubmittedReview,
      PullRequestPage<'reviews', SubmittedReview>
    >(
      octokit,
      'list submitted reviews',
      submittedReviewsQuery,
      variables,
      (data) => data?.repository?.pullRequest?.reviews
    );

    return { threads, mainThread, reviews };
  }

  async readPullRequestState(
    pullRequest: PullRequestRef
  ): Promise<{ isDraft: boolean; headSha: string; updatedAt: Date }> {
    const { owner, repo: name, pull_number: number } = pullRequestParameters(pullRequest);
    const octokit = this.installations.for(pullRequest.installationId);
    const data = await this.query<{
      repository?: {
        pullRequest?: { isDraft: boolean; headRefOid: string; updatedAt: string } | null;
      } | null;
    }>(octokit, 'read pull request state', pullRequestStateQuery, { owner, name, number });
    // An empty body with status 200 leaves no `data` at all.
    const state = data?.repository?.pullRequest;

    if (!state) {
      throw new RetryableError('read pull request state returned no pull request');
    }

    const { isDraft, headRefOid, updatedAt } = state;

    return { isDraft, headSha: headRefOid, updatedAt: new Date(updatedAt) };
  }

  async getToken(installationId: bigint | null): Promise<string> {
    const octokit = this.installations.for(installationId);
    let auth: unknown;

    try {
      // Without `refresh`, a cached App token can be 59 of its 60 minutes old.
      auth = await octokit.auth({ type: 'installation', refresh: true });
    } catch (error) {
      throw toCouncilError('get token', error);
    }

    const { token } = (auth ?? {}) as { token?: string };

    if (!token) {
      throw new RetryableError('get token returned no token');
    }

    return token;
  }

  async hasWriteAccess(
    repo: string,
    username: string,
    installationId: bigint | null
  ): Promise<boolean> {
    const octokit = this.installations.for(installationId);
    // A race, not a signal: the limit covers the token request, and `fetchWithTimeout` sets its own.
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new RetryableError('check write access got no answer within 8 seconds')),
        8000
      );
    });

    try {
      return await Promise.race([this.readWriteAccess(octokit, repo, username), deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  async resolveThread(threadId: string, installationId: bigint | null): Promise<boolean> {
    return this.setResolved('resolveReviewThread', threadId, installationId);
  }

  async reopenThread(threadId: string, installationId: bigint | null): Promise<boolean> {
    return this.setResolved('unresolveReviewThread', threadId, installationId);
  }

  async dismissBlockingReviews(pullRequest: PullRequestRef, message: string): Promise<void> {
    const octokit = this.installations.for(pullRequest.installationId);
    const { owner, repo: name, pull_number: number } = pullRequestParameters(pullRequest);
    const reviews = await this.listAllPages<
      DismissableReview,
      PullRequestPage<'reviews', DismissableReview>
    >(
      octokit,
      'list reviews to dismiss',
      dismissableReviewsQuery,
      { owner, name, number },
      (data) => data?.repository?.pullRequest?.reviews
    );
    const blocking = reviews.filter(
      ({ viewerDidAuthor, state }) => viewerDidAuthor && state === 'CHANGES_REQUESTED'
    );

    for (const { id } of blocking) {
      await this.mutateUnlessRefused(
        octokit,
        'dismissPullRequestReview',
        dismissMutation,
        { reviewId: id, message },
        'pullRequestReview',
        `review ${id}`
      );
    }
  }

  private async readWriteAccess(octokit: Octokit, repo: string, username: string) {
    const [owner, repoName] = repo.split('/');

    try {
      const { data } = await octokit.rest.repos.getCollaboratorPermissionLevel({
        owner,
        repo: repoName,
        username,
      });

      return data.permission === 'admin' || data.permission === 'write';
    } catch (error) {
      throw toCouncilError('check write access', error);
    }
  }

  private async setResolved(mutation: string, threadId: string, installationId: bigint | null) {
    return this.mutateUnlessRefused(
      this.installations.for(installationId),
      mutation,
      `mutation ($threadId: ID!) { ${mutation}(input: { threadId: $threadId }) { thread { id } } }`,
      { threadId },
      'thread',
      `thread ${threadId}`
    );
  }

  // A refusal must not stop the case, so it is a `false`, not an error.
  private async mutateUnlessRefused(
    octokit: Octokit,
    mutation: string,
    query: string,
    variables: Record<string, string>,
    field: string,
    target: string
  ): Promise<boolean> {
    try {
      const data = await this.query<Record<string, Record<string, unknown> | undefined>>(
        octokit,
        mutation,
        query,
        variables
      );

      if (!data?.[mutation]?.[field]) {
        throw new RetryableError(`${mutation} returned no ${field}`);
      }
    } catch (error) {
      const reason = error instanceof GitHubError ? error.reason : undefined;

      if (reason !== 'refused' && reason !== 'missing') {
        throw error;
      }

      this.logger.warn(`${(error as Error).message}; ${target} stays as it is`);
      return false;
    }

    return true;
  }

  // Someone may delete the council's comment during the debate; the review goes on without it.
  private warnDeleted(code: string): void {
    this.logger.warn(`the review comment of ${code} was deleted; reply not posted`);
  }

  private async threadWithRoot(
    octokit: Octokit,
    councilCase: CouncilCase,
    { githubThreadId, githubRootCommentId }: ReplyClaim
  ) {
    const threads = await this.listThreads(octokit, councilCase);
    const thread = threads.find(({ id }) => id === githubThreadId);

    return thread?.comments.some(isComment(githubRootCommentId)) ? thread : undefined;
  }

  private async postComment(
    octokit: Octokit,
    councilCase: CouncilCase,
    anchor: Anchor,
    body: string
  ): Promise<void> {
    let id: number | undefined;

    try {
      const { data } = await octokit.rest.pulls.createReviewComment({
        ...pullRequestParameters(councilCase),
        body,
        commit_id: councilCase.headSha,
        path: anchor.path,
        ...(anchor.type === 'line' ? lineFields(anchor) : { subject_type: 'file' as const }),
      });
      ({ id } = data);
    } catch (error) {
      throw toCouncilError('post review comment', error);
    }

    // Only its presence counts: a JSON number rounds a large id, so the listing gives the exact one.
    if (!id) {
      throw new RetryableError('post review comment returned no comment id');
    }
  }

  private async findMarked(
    octokit: Octokit,
    councilCase: CouncilCase,
    marker: string
  ): Promise<OpenedThread | undefined> {
    for (const { id, comments } of await this.listThreads(octokit, councilCase)) {
      const found = comments.find(isMarked(marker));

      if (found) {
        return { rootCommentId: BigInt(found.fullDatabaseId), threadId: id };
      }
    }

    return undefined;
  }

  private async readReviewState(octokit: Octokit, councilCase: CouncilCase, marker: string) {
    const { owner, repo: name, pull_number: number } = pullRequestParameters(councilCase);
    let cursor: string | undefined;
    let isOwnPullRequest: boolean;

    do {
      const data = await this.query<{
        repository?: {
          pullRequest?: { viewerDidAuthor: boolean; reviews?: Page<AuthoredBody> };
        };
      }>(octokit, 'list reviews', reviewsQuery, { owner, name, number, cursor });
      const pullRequest = data?.repository?.pullRequest;
      const page = pullRequest?.reviews;

      if (!page) {
        throw new RetryableError('list reviews returned no reviews');
      }

      const found = page.nodes.find(isMarked(marker));
      isOwnPullRequest = pullRequest.viewerDidAuthor;

      if (found) {
        return {
          markedReviewId: BigInt(found.fullDatabaseId),
          isOwnPullRequest,
        };
      }

      cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined;
    } while (cursor);

    return { isOwnPullRequest };
  }

  // shortcut: reads every comment of the pull request before each write, with no page limit, since a
  // missed comment is posted twice; narrow it when large pull requests use up the rate limit.
  private async listThreads(octokit: Octokit, councilCase: CouncilCase) {
    const { owner, repo: name, pull_number: number } = pullRequestParameters(councilCase);
    const listedThreads = await this.listAllPages<
      ListedThread,
      PullRequestPage<'reviewThreads', ListedThread>
    >(octokit, 'list review threads', threadsQuery, { owner, name, number }, (data) => {
      return data?.repository?.pullRequest?.reviewThreads;
    });
    const threads: { id: string; comments: AuthoredBody[] }[] = [];

    for (const { id, comments } of listedThreads) {
      threads.push({
        id,
        comments: await this.allComments(
          octokit,
          'list thread comments',
          commentsQuery,
          id,
          comments
        ),
      });
    }

    return threads;
  }

  private async allComments<Node>(
    octokit: Octokit,
    operation: string,
    query: string,
    threadId: string,
    first: Page<Node>
  ) {
    return this.listAllPages<Node, { node?: { comments?: Page<Node> } }>(
      octokit,
      operation,
      query,
      { threadId },
      (data) => data?.node?.comments,
      first
    );
  }

  private async listAllPages<Node, Data>(
    octokit: Octokit,
    operation: string,
    query: string,
    variables: Record<string, unknown>,
    findPage: (data: Data) => Page<Node> | undefined,
    firstPage?: Page<Node>
  ): Promise<Node[]> {
    const nodes: Node[] = [];
    let page = firstPage;
    let cursor: string | undefined;

    do {
      if (!page) {
        page = findPage(
          await this.query<Data>(octokit, operation, query, { ...variables, cursor })
        );

        if (!page) {
          throw new RetryableError(`${operation} returned no page`);
        }
      }

      nodes.push(...page.nodes);
      cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined;
      page = undefined;
    } while (cursor);

    return nodes;
  }

  private async query<Data>(
    octokit: Octokit,
    operation: string,
    query: string,
    variables: Record<string, unknown>
  ): Promise<Data> {
    try {
      return await octokit.graphql<Data>(query, variables);
    } catch (error) {
      throw toCouncilError(operation, error);
    }
  }
}
