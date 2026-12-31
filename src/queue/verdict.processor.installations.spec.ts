import { setTimeout as sleep } from 'node:timers/promises';

import { jest } from '@jest/globals';
import { Logger } from '@nestjs/common';

import {
  addEarlierCase,
  answerOld,
  claimsAnswer,
  defense,
  evaluation,
  fakeVerdict,
  mutatedThreads,
  verdict,
  type FakeVerdict,
} from '../../test/helpers/fakeVerdict.js';
import { appEnv } from '../../test/helpers/fakeGitHub.js';

import { VerdictQueue } from './verdict-queue.js';
import { VerdictProcessor } from './verdict.processor.js';

import type { NoticesService } from '#src/verdict/notices.service.js';

import type { VerdictConfig } from '#src/config/verdict-config.dto.js';

const notListed = 'installation 999 is not listed in GITHUB_APP_INSTALLATION_ID';

let court: FakeVerdict;
let processor: VerdictProcessor;
let logged: jest.SpiedFunction<Logger['error']>;

beforeEach(async () => {
  // Before the court is made: its GitHub service reads the list once.
  jest.replaceProperty(appEnv, 'GITHUB_APP_INSTALLATION_ID', '456,789');
  court = await fakeVerdict();
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  const config = { retry: { max_retry_attempts: 5, backoff_minutes: [2, 5, 15] } };
  processor = new VerdictProcessor(
    court.docket,
    court.orchestrator,
    { postOpener: () => Promise.resolve() } as unknown as NoticesService,
    config as VerdictConfig
  );
});

afterEach(async () => {
  await court.close();
  jest.restoreAllMocks();
});

// Each on its own pull request, so that none is a follow-up of another.
const caseOf = (installationId: bigint | null, prNumber = 7) =>
  court.createCase({ installationId, prNumber });

const queueCleanReview = () => court.answers.push(claimsAnswer(), verdict('Fine.'));

const statusOf = async (id: number) => (await court.docket.load(id))?.status;

/** Bounded, so that a stuck queue fails the assertion after it instead of the test's timeout. */
const waitUntilResolved = async (id: number) => {
  for (let tries = 0; tries < 200 && (await statusOf(id)) !== 'RESOLVED_APPROVED'; tries++) {
    await sleep(20);
  }
};

/** Runs one case, and tells which installations its requests and its clone used. */
const runCase = async (id: number) => {
  const { github, git } = court;
  const start = github.requests.length;
  const clones = git.checkout.mock.calls.length;

  await processor.process(id);

  return {
    requests: [...new Set(github.installationsUsed().slice(start))],
    clones: git.checkout.mock.calls
      .slice(clones)
      .map(([{ token }]) => github.installationOf(token)),
  };
};

describe('cases of two installations', () => {
  it('are both resolved, each as its own installation', async () => {
    const first = await caseOf(789n);
    const second = await caseOf(456n, 8);
    queueCleanReview();
    queueCleanReview();
    // Somebody else's comment, so that each run also asks for its author's write access.
    court.github.mainThread.push({
      fullDatabaseId: '1',
      body: 'Please look at the cart.',
      viewerDidAuthor: false,
      author: { __typename: 'User', login: 'octocat' },
      createdAt: '2026-12-24T10:00:00Z',
      updatedAt: '2026-12-24T10:00:00Z',
      isMinimized: false,
    });

    await expect(runCase(first)).resolves.toStrictEqual({ requests: ['789'], clones: ['789'] });
    expect(court.github.requests.map(({ path }) => path)).toContain(
      '/repos/acme/shop/collaborators/octocat/permission'
    );
    await expect(runCase(second)).resolves.toStrictEqual({ requests: ['456'], clones: ['456'] });
    await expect(statusOf(first)).resolves.toBe('RESOLVED_APPROVED');
    await expect(statusOf(second)).resolves.toBe('RESOLVED_APPROVED');
  });

  it('resolves a case without an installation as 456, the first listed', async () => {
    const id = await caseOf(null);
    queueCleanReview();

    await expect(runCase(id)).resolves.toStrictEqual({ requests: ['456'], clones: ['456'] });
    await expect(statusOf(id)).resolves.toBe('RESOLVED_APPROVED');
  });

  it('resolves and reopens old threads as the running case, not the earlier one', async () => {
    // C1 is left to resolve. The run carries C2 and C3 over under the codes C1 and C2.
    const earlier = await addEarlierCase(
      court,
      'SUPERSEDED',
      ['C1', 'DISMISSED'],
      ['C2', 'CONCEDED'],
      ['C3', 'CONCEDED']
    );
    await court.prisma.case.update({ where: { id: earlier }, data: { installationId: 456n } });
    const id = await caseOf(789n);
    court.answers.push(
      answerOld([
        ['C1', 'NOT_FIXED'],
        ['C2', 'FIXED'],
      ]),
      defense(['C1', 'DEFENDED']),
      evaluation(['C1', 'DISMISSED']),
      verdict('Withdrawn.')
    );

    await expect(runCase(id)).resolves.toStrictEqual({ requests: ['789'], clones: ['789'] });

    expect(mutatedThreads(court.github)).toStrictEqual(['old-C1', 'old-C2', 'old-C3', 'old-C2']);
    await expect(court.docket.load(earlier)).resolves.toMatchObject({
      claims: [{ code: 'C1', isThreadResolved: true }, {}, {}],
    });
  });
});

describe('a case of an installation that is not listed', () => {
  const expectRefused = async (id: number) => {
    await expect(court.docket.load(id)).resolves.toMatchObject({
      status: 'FAILED_PERMANENT',
      lastError: notListed,
    });
    expect(court.github.requests).toStrictEqual([]);
    expect(court.github.tokenRequests).toStrictEqual([]);
    expect(court.git.checkout).not.toHaveBeenCalled();
    expect(court.calls).toStrictEqual([]);
    expect(logged).toHaveBeenLastCalledWith(`Case ${id} failed: ${notListed}`, expect.any(String));
  };

  it('fails for good, with nothing sent, cloned or asked, also after a retry', async () => {
    const id = await caseOf(999n);

    await processor.process(id);

    await expectRefused(id);

    await expect(court.docket.retryCase(id)).resolves.toStrictEqual({ caseId: id });
    await processor.process(id);

    await expectRefused(id);
    expect(logged).toHaveBeenCalledTimes(2);
  });

  it('does not stop the queue: the next case is resolved', async () => {
    const refused = await caseOf(999n);
    const next = await caseOf(456n, 8);
    queueCleanReview();
    const queue = new VerdictQueue(processor);

    queue.enqueue(refused);
    queue.enqueue(next);

    await waitUntilResolved(next);

    await expect(statusOf(next)).resolves.toBe('RESOLVED_APPROVED');
    await expect(statusOf(refused)).resolves.toBe('FAILED_PERMANENT');
  });
});
