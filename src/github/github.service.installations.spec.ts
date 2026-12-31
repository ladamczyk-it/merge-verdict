import { StenographerService } from '#src/verdict/stenographer.service.js';

import { createOctokit } from './create-octokit.js';
import { GitHubService } from './github.service.js';

import { appEnv, reviewCase, fakeGitHub } from '../../test/helpers/fakeGitHub.js';

let github: ReturnType<typeof fakeGitHub>;
let service: GitHubService;

beforeEach(() => {
  github = fakeGitHub();
  service = new GitHubService(createOctokit({ ...appEnv, GITHUB_APP_INSTALLATION_ID: '456,789' }));
});

afterEach(() => {
  github.restore();
});

const claim = {
  code: 'C1',
  severity: 'HIGH' as const,
  title: 'A title',
  objection: 'An objection.',
  startLine: 3,
  endLine: 3,
};
const anchor = { type: 'line' as const, path: 'src/a.ts', startLine: 3, endLine: 3 };
const repliedClaim = { code: 'C1', githubRootCommentId: 500n, githubThreadId: 'thread-500' };
const rootComment = { fullDatabaseId: '500', body: 'The claim.', viewerDidAuthor: true };

// One comment more than a page, so that a second page is asked for.
const longThread = () => ({
  id: 'thread-500',
  comments: Array.from({ length: 101 }, (_, index) => ({
    ...rootComment,
    fullDatabaseId: String(500 + index),
  })),
});

const methods: [string, (forCase: typeof reviewCase) => Promise<unknown>][] = [
  ['openThread', (forCase) => service.openThread(forCase, claim, anchor)],
  [
    'reply',
    (forCase) => {
      github.threads.push({ id: 'thread-500', comments: [{ ...rootComment }] });

      return service.reply(forCase, repliedClaim, 2, 'Rebuttal.');
    },
  ],
  ['submitReview', (forCase) => service.submitReview(forCase, 'COMMENT', 'Summary.')],
  ['postCaseComment', (forCase) => service.postCaseComment(forCase, 'Opening.')],
  [
    'dismissBlockingReviews',
    (forCase) => {
      github.reviews.push({
        id: 'review-1',
        state: 'CHANGES_REQUESTED',
        viewerDidAuthor: true,
        fullDatabaseId: '1',
        body: 'Review',
      });

      return service.dismissBlockingReviews(forCase, 'Superseded by Case 13');
    },
  ],
  [
    'readComments',
    (forCase) => {
      github.threads.push(longThread());

      return service.readComments(forCase);
    },
  ],
  ['readPullRequestState', (forCase) => service.readPullRequestState(forCase)],
];

// Also proves there was at least one request: an empty list is not `[id]`.
const installationsSince = (start: number) => [...new Set(github.installationsUsed().slice(start))];

describe.each(methods)('%s', (_, call) => {
  it('uses installation 789 for a case of 789', async () => {
    await call({ ...reviewCase, installationId: 789n });

    expect(installationsSince(0)).toStrictEqual(['789']);
  });

  it('uses installation 456 for a case of 456, after one of 789 on the same service', async () => {
    await call({ ...reviewCase, installationId: 789n });
    const start = github.requests.length;

    await call({ ...reviewCase, id: 13, installationId: 456n });

    expect(installationsSince(start)).toStrictEqual(['456']);
  });

  it('uses 456, the first listed, for a case without an installation', async () => {
    await call({ ...reviewCase, installationId: null });

    expect(installationsSince(0)).toStrictEqual(['456']);
  });

  it('rejects a case of an installation that is not listed, before any request', async () => {
    const rejected = call({ ...reviewCase, installationId: 999n });

    await expect(rejected).rejects.toThrow(
      'installation 999 is not listed in GITHUB_APP_INSTALLATION_ID'
    );
    await expect(rejected).rejects.toHaveProperty('constructor', Error);
    expect(github.requests).toStrictEqual([]);
    expect(github.tokenRequests).toStrictEqual([]);
  });
});

describe('every request of a longer exchange', () => {
  const forCase = { ...reviewCase, installationId: 789n };

  it('uses installation 789 for the second page of thread comments', async () => {
    github.threads.push(longThread());

    await service.openThread(forCase, claim, anchor);

    expect(github.requests).toContainEqual(
      expect.objectContaining({
        body: expect.objectContaining({ variables: { threadId: 'thread-500', cursor: '100' } }),
      })
    );
    expect(installationsSince(0)).toStrictEqual(['789']);
  });

  it.each([
    ['readComments', () => service.readComments(forCase)],
    ['the stenographer', () => new StenographerService(service).read(forCase)],
  ])('uses installation 789 for the second comment page read by %s', async (_, read) => {
    github.threads.push(longThread());

    await read();

    expect(github.requests).toContainEqual(
      expect.objectContaining({
        body: expect.objectContaining({ variables: { threadId: 'thread-500', cursor: '100' } }),
      })
    );
    expect(installationsSince(0)).toStrictEqual(['789']);
  });
});

describe('postUnconfiguredNotice', () => {
  it('posts using an ephemeral client without adding the installation to the allowlist', async () => {
    await service.postUnconfiguredNotice(
      { repo: reviewCase.repo, prNumber: reviewCase.prNumber, installationId: 999n },
      'Not configured.'
    );

    expect(installationsSince(0)).toStrictEqual(['999']);
    expect(github.mainThread).toHaveLength(1);
    expect(github.mainThread[0].body).toBe(
      'Not configured.\n\n<!-- merge-verdict:unconfigured -->'
    );
    expect(service.isListedInstallation(999n)).toBe(false);
    await expect(
      service.postCaseComment({ ...reviewCase, installationId: 999n }, 'Should fail.')
    ).rejects.toThrow('installation 999 is not listed in GITHUB_APP_INSTALLATION_ID');
  });

  it('rejects a non-positive installation id before any request', async () => {
    await expect(
      service.postUnconfiguredNotice(
        { repo: reviewCase.repo, prNumber: reviewCase.prNumber, installationId: 0n },
        'Not configured.'
      )
    ).rejects.toThrow('installation 0 is not a valid positive integer');
    expect(github.requests).toStrictEqual([]);
    expect(github.tokenRequests).toStrictEqual([]);
  });
});
