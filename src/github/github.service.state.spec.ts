import { jest } from '@jest/globals';

import { RetryableError } from '#src/common/retryable-error.js';

import { createOctokit } from './create-octokit.js';
import { GitHubError } from './github-error.js';
import { GitHubService } from './github.service.js';

import { appEnv, councilCase, fakeGitHub, refusal } from '../../test/helpers/fakeGitHub.js';
import { stderr } from '../../test/helpers/stableStderr.js';

let github: ReturnType<typeof fakeGitHub>;
let service: GitHubService;

beforeEach(() => {
  github = fakeGitHub();
  service = new GitHubService(createOctokit(appEnv));
});

afterEach(() => {
  github.restore();
});

const read = () => service.readPullRequestState(councilCase);
const json = { headers: { 'content-type': 'application/json' } };

describe('readPullRequestState', () => {
  it('gives the draft flag, head and update time of the pull request', async () => {
    github.pullRequest = {
      isDraft: true,
      headRefOid: 'c'.repeat(40),
      updatedAt: '2026-12-24T10:05:00Z',
    };

    await expect(read()).resolves.toStrictEqual({
      isDraft: true,
      headSha: 'c'.repeat(40),
      updatedAt: new Date('2026-12-24T10:05:00Z'),
    });
  });

  it('tells a pull request that is not a draft', async () => {
    await expect(read()).resolves.toMatchObject({ isDraft: false });
  });
});

describe('the request of readPullRequestState', () => {
  it('asks once, for the pull request it was given', async () => {
    await service.readPullRequestState({ repo: 'acme/shop', prNumber: 7, installationId: 456n });

    expect(github.requests).toStrictEqual([
      {
        method: 'POST',
        path: '/graphql',
        body: {
          // The fake answers any query with `isDraft`, so only this catches a misspelt field.
          query: expect.stringMatching(
            /pullRequest\(number: \$number\)\s*\{\s*isDraft\s+headRefOid\s+updatedAt\s*\}/
          ),
          variables: { owner: 'acme', name: 'shop', number: 7 },
        },
      },
    ]);
  });
});

describe('readPullRequestState without a pull request in the answer', () => {
  it('asks for a retry when the pull request is null', async () => {
    github.pullRequest = null;

    await expect(read()).rejects.toThrow(RetryableError);
  });

  it.each([
    { answer: 'a null repository', response: new Response('{"data":{"repository":null}}', json) },
    { answer: 'an empty body', response: new Response('') },
  ])('asks for a retry after $answer', async ({ response }) => {
    github.graphqlAnswers.push(response);

    await expect(read()).rejects.toThrow(RetryableError);
  });
});

describe('readPullRequestState with a failed request', () => {
  it.each([
    { name: 'RATE_LIMITED', fail: () => github.failGraphql('RATE_LIMITED'), logged: [] },
    {
      name: 'HTTP 500',
      fail: () => github.graphqlAnswers.push(refusal(500)),
      logged: [['POST /graphql - five-zero-zero with id UNKNOWN in #ms']],
    },
  ])('asks for a retry after $name', async ({ fail, logged }) => {
    // Octokit binds console.error when it is first imported; stableStderr's seam is behind it.
    const printed = jest.spyOn(stderr, 'write').mockImplementation(() => undefined);
    fail();

    const result = read();

    await expect(result).rejects.toThrow(RetryableError);
    await expect(result).rejects.toThrow(/^read pull request state failed/);
    expect(printed.mock.calls).toStrictEqual(logged);
    printed.mockRestore();
  });

  it('reports a pull request that is not there', async () => {
    github.failGraphql('NOT_FOUND');

    const result = read();

    await expect(result).rejects.toThrow(GitHubError);
    await expect(result).rejects.toThrow(/^read pull request state failed/);
    await expect(result).rejects.toMatchObject({ reason: 'missing' });
  });
});
