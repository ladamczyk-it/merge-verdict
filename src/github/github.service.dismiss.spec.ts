import { jest } from '@jest/globals';
import { Logger } from '@nestjs/common';

import { RetryableError } from '#src/common/retryable-error.js';

import { createOctokit } from './create-octokit.js';
import { GitHubService } from './github.service.js';

import { appEnv, councilCase, fakeGitHub } from '../../test/helpers/fakeGitHub.js';

import type { SubmittedReview } from './pull-request-comments.js';

let github: ReturnType<typeof fakeGitHub>;
let service: GitHubService;

beforeEach(() => {
  github = fakeGitHub();
  service = new GitHubService(createOctokit(appEnv));
});

afterEach(() => {
  github.restore();
  jest.restoreAllMocks();
});

const spyOnWarn = () => jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

const addReview = (
  id: string,
  state: SubmittedReview['state'] = 'CHANGES_REQUESTED',
  viewerDidAuthor = true
) => github.reviews.push({ id, state, viewerDidAuthor, fullDatabaseId: '1', body: 'Review' });

const dismiss = () => service.dismissBlockingReviews(councilCase, 'Superseded by Case 13');

const mutations = () =>
  github.requests
    .map(({ body }) => body as { query?: string; variables?: Record<string, unknown> } | undefined)
    .filter((body) => body?.query?.startsWith('mutation'));

const dismissedIds = () => mutations().map((body) => body?.variables?.reviewId);

describe('dismissBlockingReviews', () => {
  it("dismisses the council's own blocking review with the given message", async () => {
    addReview('review-1');

    await dismiss();

    expect(mutations()).toStrictEqual([
      {
        query: expect.stringMatching(
          /\bdismissPullRequestReview\(input: \{ pullRequestReviewId: \$reviewId, message: \$message \}\)/
        ),
        variables: { reviewId: 'review-1', message: 'Superseded by Case 13' },
      },
    ]);
  });

  it.each([
    { name: "somebody else's blocking review", state: 'CHANGES_REQUESTED', isOwn: false },
    { name: "the council's comment", state: 'COMMENTED', isOwn: true },
    { name: "the council's approval", state: 'APPROVED', isOwn: true },
    { name: "the council's dismissed review", state: 'DISMISSED', isOwn: true },
  ] as const)('leaves $name alone', async ({ state, isOwn }) => {
    addReview('review-1', state, isOwn);

    await dismiss();

    expect(mutations()).toStrictEqual([]);
  });

  it('dismisses a blocking review on the second page of 100', async () => {
    for (let index = 0; index < 100; index++) {
      addReview(`comment-${index}`, 'COMMENTED');
    }
    addReview('review-101');

    await dismiss();

    expect(dismissedIds()).toStrictEqual(['review-101']);
  });

  it('warns about a forbidden dismissal and dismisses the next review', async () => {
    const warn = spyOnWarn();
    addReview('review-first');
    addReview('review-second');
    github.failMutation('FORBIDDEN');

    await expect(dismiss()).resolves.toBeUndefined();

    expect(warn.mock.calls).toStrictEqual([[expect.stringContaining('review-first')]]);
    expect(dismissedIds()).toStrictEqual(['review-first', 'review-second']);
    expect(github.reviews[1].state).toBe('DISMISSED');
  });

  it('resolves with a warning when the review is not found', async () => {
    const warn = spyOnWarn();
    addReview('review-1');
    github.failMutation('NOT_FOUND');

    await expect(dismiss()).resolves.toBeUndefined();

    expect(warn.mock.calls).toStrictEqual([[expect.stringContaining('review-1')]]);
  });

  it.each([
    { name: 'an untyped GraphQL error', fail: () => github.failMutation() },
    {
      name: 'an answer without the review',
      fail: () =>
        github.mutationAnswers.push(
          new Response('{"data":{"dismissPullRequestReview":{"pullRequestReview":null}}}', {
            headers: { 'content-type': 'application/json' },
          })
        ),
    },
  ])('asks for a retry after $name', async ({ fail }) => {
    addReview('review-1');
    fail();

    await expect(dismiss()).rejects.toThrow(RetryableError);
  });

  it('sends no mutation on a second call after a success', async () => {
    addReview('review-1');
    await dismiss();

    await dismiss();

    expect(dismissedIds()).toStrictEqual(['review-1']);
  });

  it('dismisses a blocking review the council submitted', async () => {
    const reviewId = await service.submitReview(councilCase, 'REQUEST_CHANGES', 'Case 12');

    await dismiss();

    expect(dismissedIds()).toStrictEqual([`review-${reviewId}`]);
  });
});
