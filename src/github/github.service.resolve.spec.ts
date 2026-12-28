import { jest } from '@jest/globals';
import { Logger } from '@nestjs/common';

import { RetryableError } from '#src/common/retryable-error.js';

import { createOctokit } from './create-octokit.js';
import { GitHubError } from './github-error.js';
import { GitHubService } from './github.service.js';

import { appEnv, fakeGitHub } from '../../test/helpers/fakeGitHub.js';

let github: ReturnType<typeof fakeGitHub>;
let service: GitHubService;

beforeEach(() => {
  github = fakeGitHub();
  service = new GitHubService(createOctokit({ ...appEnv, GITHUB_APP_INSTALLATION_ID: '456,789' }));
});

afterEach(() => {
  github.restore();
  jest.restoreAllMocks();
});

const spyOnWarn = () => jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
const methods = ['resolveThread', 'reopenThread'] as const;

describe('resolveThread', () => {
  it('sends resolveReviewThread with the thread id as a variable and returns true', async () => {
    await expect(service.resolveThread('thread-500', 456n)).resolves.toBe(true);

    expect(github.requests).toMatchObject([
      {
        path: '/graphql',
        body: {
          query: expect.stringMatching(/\bresolveReviewThread\(/),
          variables: { threadId: 'thread-500' },
        },
      },
    ]);
  });
});

describe('reopenThread', () => {
  it('sends unresolveReviewThread with the thread id as a variable and returns true', async () => {
    await expect(service.reopenThread('thread-500', 456n)).resolves.toBe(true);

    expect(github.requests).toMatchObject([
      {
        path: '/graphql',
        body: {
          query: expect.stringMatching(/\bunresolveReviewThread\(/),
          variables: { threadId: 'thread-500' },
        },
      },
    ]);
  });
});

describe('a forbidden mutation', () => {
  it.each(methods)('gives false and one warning naming the thread id from %s', async (method) => {
    const warn = spyOnWarn();
    github.failGraphql('FORBIDDEN');

    await expect(service[method]('thread-500', 456n)).resolves.toBe(false);

    expect(warn.mock.calls).toStrictEqual([[expect.stringContaining('thread-500')]]);
  });
});

describe('a mutation on a missing thread', () => {
  it.each(methods)('gives false and one warning from %s', async (method) => {
    const warn = spyOnWarn();
    github.failGraphql('NOT_FOUND');

    await expect(service[method]('thread-500', 456n)).resolves.toBe(false);

    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('a mutation that failed for now', () => {
  it.each(
    methods.flatMap((method) => [
      { method, name: 'RATE_LIMITED', fail: () => github.failGraphql('RATE_LIMITED') },
      { method, name: 'an error without a type', fail: () => github.failGraphql() },
      {
        method,
        name: 'a 500',
        fail: () => github.graphqlAnswers.push(new Response('{}', { status: 500 })),
      },
    ])
  )('throws RetryableError from $method after $name', async ({ method, fail }) => {
    fail();

    await expect(service[method]('thread-500', 456n)).rejects.toThrow(RetryableError);
  });
});

describe('an unprocessable mutation', () => {
  it.each(methods)('throws GitHubError from %s', async (method) => {
    github.failGraphql('UNPROCESSABLE');

    await expect(service[method]('thread-500', 456n)).rejects.toThrow(GitHubError);
  });
});

describe('getToken', () => {
  it('asks for a new token on every call', async () => {
    await service.getToken(456n);

    await expect(service.getToken(456n)).resolves.toBe('ghs_2');

    const tokenRequest = { method: 'POST', path: '/app/installations/456/access_tokens' };
    expect(github.tokenRequests).toMatchObject([tokenRequest, tokenRequest]);
  });
});

describe('a success answer without the expected field', () => {
  it.each(methods)('asks for a retry from %s', async (method) => {
    github.graphqlAnswers.push(new Response(''));

    await expect(service[method]('thread-500', 456n)).rejects.toThrow(RetryableError);
  });

  it('asks for a retry from getToken', async () => {
    github.tokenAnswers.push(new Response('', { status: 201 }));

    await expect(service.getToken(456n)).rejects.toThrow(RetryableError);
  });
});

describe('the installation of a call', () => {
  const calls: [string, (installationId: bigint | null) => Promise<unknown>][] = [
    ['getToken', (installationId) => service.getToken(installationId)],
    ...methods.map((method): (typeof calls)[number] => [
      method,
      (installationId) => service[method]('thread-500', installationId),
    ]),
  ];
  // A token is asked for under the installation's path; a thread mutation is sent with its token.
  const installationsUsed = () => [
    ...github.tokenRequests.map(({ path }) => path.split('/').at(-2)),
    ...github.installationsUsed(),
  ];

  it('makes getToken ask installation 789 for a case of 789', async () => {
    await service.getToken(789n);

    expect(github.tokenRequests).toMatchObject([
      { method: 'POST', path: '/app/installations/789/access_tokens' },
    ]);
  });

  it.each(methods)('makes %s run as installation 789 for a case of 789', async (method) => {
    await service[method]('thread-500', 789n);

    expect(github.installationsUsed()).toStrictEqual(['789']);
  });

  it.each(calls)('makes %s use 456, the first listed, without an installation', async (_, call) => {
    await call(null);

    expect(new Set(installationsUsed())).toStrictEqual(new Set(['456']));
  });

  it.each(calls)('makes %s use 456 after a call for 789 on the same service', async (_, call) => {
    await call(789n);
    github.tokenRequests.length = 0;
    github.requests.length = 0;

    await call(456n);

    expect(new Set(installationsUsed())).toStrictEqual(new Set(['456']));
  });

  it.each(calls)('rejects %s for an installation that is not listed', async (_, call) => {
    const rejected = call(999n);

    await expect(rejected).rejects.toThrow(
      'installation 999 is not listed in GITHUB_APP_INSTALLATION_ID'
    );
    await expect(rejected).rejects.toHaveProperty('constructor', Error);
    expect(github.requests).toStrictEqual([]);
    expect(github.tokenRequests).toStrictEqual([]);
  });
});

describe('getToken refused', () => {
  it('throws the sorted error', async () => {
    github.tokenAnswers.push(new Response('{}', { status: 500 }));

    await expect(service.getToken(456n)).rejects.toThrow(RetryableError);
  });
});
