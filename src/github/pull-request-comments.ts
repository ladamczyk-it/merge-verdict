export interface ListedComment {
  /** Never `databaseId`: a JSON number rounds a large id. */
  fullDatabaseId: string;
  body: string;
  viewerDidAuthor: boolean;
  /** `null`: the account was deleted. */
  author: { __typename: string; login: string } | null;
  createdAt: string;
  updatedAt: string;
  /** Somebody hid it. */
  isMinimized: boolean;
}

export interface ThreadComment extends ListedComment {
  originalCommit: { oid: string } | null;
}

export interface CommentThread {
  id: string;
  isResolved: boolean;
  resolvedBy: { login: string } | null;
  isOutdated: boolean;
  path: string;
  subjectType: 'LINE' | 'FILE';
  diffSide: 'LEFT' | 'RIGHT';
  startDiffSide: 'LEFT' | 'RIGHT' | null;
  line: number | null;
  startLine: number | null;
  originalLine: number | null;
  originalStartLine: number | null;
  comments: ThreadComment[];
}

export interface SubmittedReview extends ListedComment {
  state: 'COMMENTED' | 'APPROVED' | 'CHANGES_REQUESTED' | 'DISMISSED';
  commit: { oid: string } | null;
}

export interface PullRequestComments {
  threads: CommentThread[];
  mainThread: ListedComment[];
  reviews: SubmittedReview[];
}

export const pageFields = 'pageInfo { hasNextPage endCursor }';
const commentFields =
  'fullDatabaseId body viewerDidAuthor author { __typename login } createdAt updatedAt isMinimized';
const threadCommentFields = `${pageFields} nodes { ${commentFields} originalCommit { oid } }`;

export const commentThreadsQuery = `query ($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $cursor) {
        ${pageFields}
        nodes {
          id isResolved resolvedBy { login } isOutdated path subjectType diffSide startDiffSide
          line startLine originalLine originalStartLine
          comments(first: 100) { ${threadCommentFields} }
        }
      }
    }
  }
}`;

export const moreThreadCommentsQuery = `query ($threadId: ID!, $cursor: String) {
  node(id: $threadId) {
    ... on PullRequestReviewThread { comments(first: 100, after: $cursor) { ${threadCommentFields} } }
  }
}`;

export const mainThreadQuery = `query ($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      comments(first: 100, after: $cursor) { ${pageFields} nodes { ${commentFields} } }
    }
  }
}`;

export const submittedReviewsQuery = `query ($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviews(first: 100, after: $cursor) { ${pageFields} nodes { ${commentFields} state commit { oid } } }
    }
  }
}`;
