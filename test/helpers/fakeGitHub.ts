import { createHmac, generateKeyPairSync } from 'node:crypto';

import { jest } from '@jest/globals';

import type {
  CommentThread,
  SubmittedReview,
  ThreadComment,
} from '#src/github/pull-request-comments.js';

/** A GitHub App login with a throwaway key. */
export const appEnv = {
  GITHUB_APP_ID: '123',
  GITHUB_APP_PRIVATE_KEY: generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  }).privateKey,
  GITHUB_APP_INSTALLATION_ID: '456',
  GITHUB_WEBHOOK_SECRET: 'webhook-secret',
  // Empty, so that a developer's .env can't change e2e results.
  TARGET_EVENTS: '',
};

/** The `x-hub-signature-256` header GitHub sends with this body. */
export const sign = (body: string, secret = appEnv.GITHUB_WEBHOOK_SECRET): string =>
  `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

export const isTokenPath = (path: string): boolean => path.endsWith('/access_tokens');

export interface FakeComment extends Partial<ThreadComment>, Partial<SubmittedReview> {
  fullDatabaseId: string;
  body: string;
  viewerDidAuthor: boolean;
  /** The GraphQL node id of a review. */
  id?: string;
}

export interface FakeThread extends Partial<Omit<CommentThread, 'id' | 'comments'>> {
  id: string;
  comments: FakeComment[];
}

export const reviewCase = {
  id: 12,
  createdAt: new Date(1766480000000),
  repo: 'acme/shop',
  prNumber: 7,
  headSha: 'a'.repeat(40),
  installationId: 456n as bigint | null,
};

interface RecordedRequest {
  method: string;
  path: string;
  body?: Record<string, unknown>;
}

/** `unanswered` is a request that never ends. */
type FakeAnswer = Response | 'unanswered';

interface MutationVariables {
  threadId?: string;
  reviewId?: string;
}

const json = (body: string, status = 200): Response =>
  new Response(body, { status, headers: { 'content-type': 'application/json' } });

export const refusal = (status: number): Response => json('{"message":"Refused"}', status);

const reviewStates = {
  APPROVE: 'APPROVED',
  REQUEST_CHANGES: 'CHANGES_REQUESTED',
  COMMENT: 'COMMENTED',
} as const;

const graphqlError = (type?: string): Response =>
  json(JSON.stringify({ errors: [{ type, message: 'Refused' }] }));

// The cursor is the index of the next node.
const page = <Node>(nodes: Node[], cursor?: string) => {
  const start = Number(cursor ?? 0);
  const end = start + 100;

  return {
    pageInfo: { hasNextPage: end < nodes.length, endCursor: String(end) },
    nodes: nodes.slice(start, end),
  };
};

export const fakeGitHub = () => {
  const realFetch = globalThis.fetch;
  const threads: FakeThread[] = [];
  const reviews: FakeComment[] = [];
  const mainThread: FakeComment[] = [];
  const requests: RecordedRequest[] = [];
  const tokenRequests: RecordedRequest[] = [];
  /** Given to the next posts, in order, in place of the usual answer. */
  const postAnswers: { response: Response; isStored: boolean; meanwhile?: () => void }[] = [];
  /** Given to the next GraphQL requests, in order, in place of the usual answer. */
  const graphqlAnswers: Response[] = [];
  /** As `graphqlAnswers`, but the next mutations only; such a mutation changes nothing. */
  const mutationAnswers: Response[] = [];
  /** Given to the next token requests, in order, in place of a new token. */
  const tokenAnswers: FakeAnswer[] = [];
  /** Given to the next permission requests, in order, in place of `permission`. */
  const permissionAnswers: FakeAnswer[] = [];
  let tokenCount = 0;
  const tokenInstallations = new Map<string, string>();
  const authorizations = new WeakMap<RecordedRequest, string>();
  const installationOf = (token: string): string | undefined => tokenInstallations.get(token);
  const github = {
    graphqlAnswers,
    mutationAnswers,
    tokenAnswers,
    permissionAnswers,
    /** What every user may do in the repository. */
    permission: 'write' as string | undefined,
    /** By login; wins over `permission`. */
    permissions: {} as Record<string, string>,
    threads,
    reviews,
    mainThread,
    /** What the state query answers; `null` is a pull request GitHub doesn't give. */
    pullRequest: {
      isDraft: false,
      headRefOid: reviewCase.headSha,
      updatedAt: '2026-12-24T10:00:00Z',
    } as { isDraft: boolean; headRefOid: string; updatedAt: string } | null,
    /** What REST answers for the pull request. */
    restPullRequest: undefined as object | undefined,
    /** Whether the App opened the pull request. */
    isOwnPullRequest: false,
    /** Every request but those for a token, which are in `tokenRequests`. */
    requests,
    tokenRequests,
    /** The installation a `ghs_<n>` token was made for. */
    installationOf,
    /** The installation each of `requests` was sent as. */
    installationsUsed: () =>
      requests.map((request) =>
        installationOf(authorizations.get(request)?.replace('token ', '') ?? '')
      ),
    postAnswers,
    nextCommentId: 1000n,
    posts: () => requests.filter(({ path }) => path !== '/graphql'),
    /** `meanwhile` is what happens on GitHub while the post is being refused. */
    refuse: (status: number, meanwhile?: () => void) =>
      postAnswers.push({
        response: refusal(status),
        isStored: false,
        meanwhile,
      }),
    /** A success answer with this text; `isStored` says whether the comment was created. */
    answerPost: (text: string, isStored: boolean) =>
      postAnswers.push({ response: json(text, 201), isStored }),
    /** A GraphQL error of this type, as GitHub sends it: status 200. */
    failGraphql: (type?: string) => graphqlAnswers.push(graphqlError(type)),
    failMutation: (type?: string) => mutationAnswers.push(graphqlError(type)),
    restore: () => {
      globalThis.fetch = realFetch;
    },
  };

  const commentPage = (comments: FakeComment[], cursor?: string) => page(comments, cursor);

  const graphql = (query: string, { threadId, cursor }: { threadId?: string; cursor?: string }) => {
    if (query.includes('reviews(')) {
      const pullRequest = {
        viewerDidAuthor: github.isOwnPullRequest,
        reviews: page(reviews, cursor),
      };

      return { repository: { pullRequest } };
    }

    if (query.includes('isDraft')) {
      return { repository: { pullRequest: github.pullRequest } };
    }

    if (threadId) {
      const thread = threads.find(({ id }) => id === threadId);

      return { node: { comments: commentPage(thread?.comments ?? [], cursor) } };
    }

    if (/pullRequest\([^)]*\)\s*\{\s*comments\(/.test(query)) {
      return { repository: { pullRequest: { comments: page(mainThread, cursor) } } };
    }

    if (!query.includes('reviewThreads(')) {
      throw new Error(`fakeGitHub has no answer for ${query}`);
    }

    const { pageInfo, nodes } = page(threads, cursor);
    const reviewThreads = {
      pageInfo,
      nodes: nodes.map((thread) => ({ ...thread, comments: commentPage(thread.comments) })),
    };

    return { repository: { pullRequest: { reviewThreads } } };
  };

  // `store` puts the new comment where the request says; it is not run for a refused post.
  const post = (store: (id: bigint) => void): Response => {
    const override = postAnswers.shift();
    override?.meanwhile?.();

    if (override && !override.isStored) {
      return override.response;
    }

    const id = github.nextCommentId++;
    store(id);

    // Written by hand: JSON.stringify takes no bigint, and a number would round it.
    return override?.response ?? json(`{"id":${id}}`, 201);
  };

  const ownComment = (id: bigint, body: string): FakeComment => ({
    fullDatabaseId: String(id),
    body,
    viewerDidAuthor: true,
  });

  const postComment = (body: string): Response =>
    post((id) => threads.push({ id: `thread-${id}`, comments: [ownComment(id, body)] }));

  const postReply = (rootId: string, body: string): Response => {
    const thread = threads.find(({ comments }) =>
      comments.some(({ fullDatabaseId }) => fullDatabaseId === rootId)
    );

    return thread
      ? post((id) => thread.comments.push(ownComment(id, body)))
      : json('{"message":"Not Found"}', 404);
  };

  const dismissReview = (reviewId: string) => {
    const review = reviews.find(({ id }) => id === reviewId);

    if (review) {
      review.state = 'DISMISSED';
    }

    return { pullRequestReview: { id: reviewId } };
  };

  const mutate = (name: string, { threadId, reviewId }: MutationVariables): Response => {
    const override = mutationAnswers.shift() ?? graphqlAnswers.shift();

    if (override) {
      return override;
    }

    const result = reviewId ? dismissReview(reviewId) : { thread: { id: threadId } };

    return json(JSON.stringify({ data: { [name]: result } }));
  };

  const answerGraphql = ({ query, variables }: { query: string; variables: object }) => {
    const mutation = /^mutation\b[^{]*\{\s*(\w+)/.exec(query)?.[1];

    return mutation
      ? mutate(mutation, variables)
      : (graphqlAnswers.shift() ?? json(JSON.stringify({ data: graphql(query, variables) })));
  };

  // Each request gets a new token: `ghs_1`, `ghs_2` and so on.
  const installationToken = (path: string): Response => {
    const token = `ghs_${++tokenCount}`;
    tokenInstallations.set(token, path.split('/').at(-2) ?? '');

    return json(
      JSON.stringify({ token, expires_at: '2999-01-01T00:00:00Z', permissions: {} }),
      201
    );
  };

  const answer = ({ method, path, body }: RecordedRequest): FakeAnswer => {
    if (method === 'POST' && path === '/graphql') {
      return answerGraphql(body as { query: string; variables: object });
    }

    if (method === 'POST' && isTokenPath(path)) {
      return tokenAnswers.shift() ?? installationToken(path);
    }

    if (method === 'POST' && /\/pulls\/\d+\/comments$/.test(path)) {
      return postComment(body?.body as string);
    }

    if (method === 'POST' && /\/issues\/\d+\/comments$/.test(path)) {
      return post((id) => mainThread.push(ownComment(id, body?.body as string)));
    }

    if (method === 'GET' && /\/pulls\/\d+$/.test(path)) {
      return json(JSON.stringify(github.restPullRequest));
    }

    const login = /\/collaborators\/([^/]+)\/permission$/.exec(path)?.[1];

    if (method === 'GET' && login) {
      const permission = github.permissions[login] ?? github.permission;

      return permissionAnswers.shift() ?? json(JSON.stringify({ permission }));
    }

    const rootId = /\/pulls\/\d+\/comments\/(\d+)\/replies$/.exec(path)?.[1];

    if (method === 'POST' && rootId) {
      return postReply(rootId, body?.body as string);
    }

    if (method === 'POST' && /\/pulls\/\d+\/reviews$/.test(path)) {
      const event = body?.event as keyof typeof reviewStates;

      return post((id) =>
        reviews.push({
          ...ownComment(id, body?.body as string),
          id: `review-${id}`,
          state: reviewStates[event],
        })
      );
    }

    throw new Error(`fakeGitHub has no answer for ${method} ${path}`);
  };

  globalThis.fetch = jest.fn<typeof fetch>((input, init) => {
    const request: RecordedRequest = {
      method: init?.method ?? 'GET',
      path: new URL(input as string).pathname,
      body: init?.body ? JSON.parse(init.body as string) : undefined,
    };
    (isTokenPath(request.path) ? tokenRequests : requests).push(request);
    const { authorization } = (init?.headers ?? {}) as Record<string, string>;
    authorizations.set(request, authorization);

    const response = answer(request);

    return response === 'unanswered'
      ? new Promise<Response>(() => undefined)
      : Promise.resolve(response);
  });

  return github;
};
