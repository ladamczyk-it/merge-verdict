import { Logger } from '@nestjs/common';
import { jest } from '@jest/globals';

import { Prisma } from '#generated/prisma/client.js';
import { RetryableError } from '#src/common/retryable-error.js';
import { UnreviewableError } from '#src/common/unreviewable-error.js';

import { fakeVerdict, type FakeVerdict } from '../../test/helpers/fakeVerdict.js';
import { minutesAgo, secondsFromNow } from '../../test/helpers/time.js';

import { VerdictProcessor } from './verdict.processor.js';

import type { VerdictConfig } from '#src/config/verdict-config.dto.js';
import type { NoticesService } from '#src/verdict/notices.service.js';
import type { OrchestratorService } from '#src/verdict/orchestrator.service.js';

let verdict: FakeVerdict;
let run: ReturnType<typeof jest.fn<OrchestratorService['run']>>;
let processor: VerdictProcessor;
let postOpener: ReturnType<typeof jest.fn<NoticesService['postOpener']>>;
let logged: Record<'log' | 'warn' | 'error', jest.SpiedFunction<Logger['log']>>;

beforeEach(async () => {
  verdict = await fakeVerdict();
  const silence = (level: 'log' | 'warn' | 'error') =>
    jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  logged = { log: silence('log'), warn: silence('warn'), error: silence('error') };
  run = jest.fn<OrchestratorService['run']>().mockResolvedValue();
  postOpener = jest.fn<NoticesService['postOpener']>().mockResolvedValue();
  const config = { retry: { max_retry_attempts: 5, backoff_minutes: [2, 5, 15] } };
  processor = new VerdictProcessor(
    verdict.docket,
    { run } as unknown as OrchestratorService,
    { postOpener } as unknown as NoticesService,
    config as VerdictConfig
  );
});

afterEach(async () => {
  await verdict.close();
  jest.restoreAllMocks();
});

const processCase = (caseId: number) => processor.process(caseId);

describe('a case that is taken', () => {
  it('is run once with its id, and a resolving run leaves the row as the run left it', async () => {
    const id = await verdict.createCase();
    let left: unknown;
    run.mockImplementation(async (caseId) => {
      await verdict.prisma.case.update({ where: { id: caseId }, data: { currentTurn: 3 } });
      left = await verdict.docket.load(caseId);
    });

    await expect(processCase(id)).resolves.toBeUndefined();

    expect(run.mock.calls).toStrictEqual([[id]]);
    await expect(verdict.docket.load(id)).resolves.toStrictEqual(left);
  });
});

describe('a case whose wait has ended', () => {
  it('gets its opener before the run, and only the first time', async () => {
    const id = await verdict.createCase({ startAfter: minutesAgo(1) });
    run.mockImplementation(() => Promise.reject(new RetryableError('busy')));

    await processCase(id);
    await verdict.prisma.case.update({ where: { id }, data: { nextRetryAt: minutesAgo(1) } });
    await processCase(id);

    expect(run).toHaveBeenCalledTimes(2);
    expect(postOpener.mock.calls).toStrictEqual([[id]]);
  });
});

describe('a case that is not run', () => {
  it('cannot be taken, and process resolves', async () => {
    const id = await verdict.createCase({ status: 'SUPERSEDED' });

    await expect(processCase(id)).resolves.toBeUndefined();

    expect(run).not.toHaveBeenCalled();
  });
});

const minutesFromNow = (minutes: number) => secondsFromNow(minutes * 60);

describe('a stale case at the retry limit', () => {
  it('is not run and logs one error', async () => {
    const id = await verdict.createCase({
      status: 'IN_PROGRESS',
      retryCount: 5,
      lockedAt: minutesAgo(11),
    });

    await expect(processCase(id)).resolves.toBeUndefined();

    expect(run).not.toHaveBeenCalled();
    expect(logged.error.mock.calls).toStrictEqual([[expect.stringContaining(`Case ${id} `)]]);
  });
});

/** `date` is `minutes` from now, give or take 5 seconds. */
const expectMinutesAhead = (date: Date | null | undefined, minutes: number) => {
  expect(Math.abs((date?.getTime() ?? 0) - minutesFromNow(minutes).getTime())).toBeLessThan(5000);
};

describe('a run that rejects with a RetryableError', () => {
  it.each([
    [0, 2],
    [1, 5],
    [2, 15],
    [3, 15],
  ])('at count %i waits %i minutes for the next retry', async (retryCount, minutes) => {
    const id = await verdict.createCase({ retryCount });
    run.mockRejectedValue(new RetryableError('the CLI is busy'));

    await expect(processCase(id)).resolves.toBeUndefined();

    const loaded = await verdict.docket.load(id);
    expect(loaded).toMatchObject({
      status: 'RETRY_WAIT',
      retryCount: retryCount + 1,
      lastError: 'the CLI is busy',
    });
    expectMinutesAhead(loaded?.nextRetryAt, minutes);
  });
});

describe('a RetryableError that names a time', () => {
  it.each([
    [60, 60],
    [1, 2],
  ])('%i minutes ahead waits %i minutes', async (ahead, minutes) => {
    const id = await verdict.createCase();
    run.mockRejectedValue(
      new RetryableError('the limit resets later', { retryAt: minutesFromNow(ahead) })
    );

    await processCase(id);

    const loaded = await verdict.docket.load(id);
    expect(loaded).toMatchObject({ status: 'RETRY_WAIT', retryCount: 1 });
    expectMinutesAhead(loaded?.nextRetryAt, minutes);
  });
});

describe('a RetryableError near the retry limit', () => {
  it.each([
    [4, 'RETRY_WAIT'],
    [5, 'FAILED_PERMANENT'],
  ])('at count %i gives %s with count 5', async (retryCount, status) => {
    const id = await verdict.createCase({ retryCount, lastError: 'an earlier error' });
    run.mockRejectedValue(new RetryableError('still busy'));

    await processCase(id);

    await expect(verdict.docket.load(id)).resolves.toMatchObject({
      status,
      retryCount: 5,
      lastError: 'still busy',
    });
  });
});

describe('a database error', () => {
  it.each([
    ['P1008', 'RETRY_WAIT'],
    ['P2002', 'FAILED_PERMANENT'],
  ])('with code %s gives %s', async (code, status) => {
    const id = await verdict.createCase();
    run.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('the database said no', {
        code,
        clientVersion: '7.10.1',
      })
    );

    await processCase(id);

    await expect(verdict.docket.load(id)).resolves.toMatchObject({ status });
  });
});

describe('an error that is not retried', () => {
  it.each([
    [
      'an UnreviewableError',
      new UnreviewableError('the diff is too large'),
      'the diff is too large',
    ],
    ['a plain Error', new Error('not a git repository'), 'not a git repository'],
    ['a thrown string', 'something broke', 'something broke'],
  ])('%s fails the case for good', async (_name, thrown, lastError) => {
    const id = await verdict.createCase();
    run.mockRejectedValue(thrown);

    await expect(processCase(id)).resolves.toBeUndefined();

    await expect(verdict.docket.load(id)).resolves.toMatchObject({
      status: 'FAILED_PERMANENT',
      retryCount: 0,
      lastError,
    });
  });
});

describe('a run that supersedes the case and then rejects', () => {
  it('leaves it SUPERSEDED, and process resolves', async () => {
    const id = await verdict.createCase();
    run.mockImplementation(async (caseId) => {
      await verdict.prisma.case.update({ where: { id: caseId }, data: { status: 'SUPERSEDED' } });
      throw new Error('the branch moved');
    });

    await expect(processCase(id)).resolves.toBeUndefined();

    await expect(verdict.docket.load(id)).resolves.toMatchObject({
      status: 'SUPERSEDED',
      lastError: null,
    });
    expect(logged.log.mock.calls).toStrictEqual([[expect.stringContaining(`Case ${id} `)]]);
    expect(logged.error).not.toHaveBeenCalled();
  });
});

describe('a recorded failure', () => {
  it('logs a warning for a retry', async () => {
    const id = await verdict.createCase();
    run.mockRejectedValue(new RetryableError('the CLI is busy'));

    await processCase(id);

    expect(logged.warn.mock.calls).toStrictEqual([
      [expect.stringContaining(`Case ${id} will be retried: the CLI is busy`)],
    ]);
    expect(logged.error).not.toHaveBeenCalled();
  });

  it('logs an error with the stack for a permanent failure', async () => {
    const id = await verdict.createCase();
    const failure = new Error('not a git repository');
    run.mockRejectedValue(failure);

    await processCase(id);

    expect(logged.error.mock.calls).toStrictEqual([
      [expect.stringContaining(`Case ${id} failed: not a git repository`), failure.stack],
    ]);
  });
});

describe('a docket that cannot record the failure', () => {
  it('makes process reject', async () => {
    const id = await verdict.createCase();
    const lost = new Error('the database is gone');
    run.mockRejectedValue(new Error('the debate failed'));
    jest.spyOn(verdict.docket, 'saveFailure').mockRejectedValue(lost);

    await expect(processCase(id)).rejects.toBe(lost);
  });
});

describe('a run that rejects after the service began to stop', () => {
  it('logs one warning with the case id and the error message, and saves no failure', async () => {
    const id = await verdict.createCase();
    const saveFailure = jest.spyOn(verdict.docket, 'saveFailure');
    run.mockImplementation(() => {
      processor.onModuleDestroy();
      return Promise.reject(new Error('the database is closed'));
    });

    await expect(processCase(id)).resolves.toBeUndefined();

    expect(logged.warn.mock.calls).toStrictEqual([
      [expect.stringMatching(new RegExp(`Case ${id} .*the database is closed`))],
    ]);
    expect(logged.error).not.toHaveBeenCalled();
    expect(saveFailure).not.toHaveBeenCalled();
  });
});

describe('a case that was still waiting when the service began to stop', () => {
  it('is neither taken nor run', async () => {
    const id = await verdict.createCase();
    processor.onModuleDestroy();

    await processCase(id);

    expect(run).not.toHaveBeenCalled();
    await expect(verdict.docket.load(id)).resolves.toMatchObject({ status: 'QUEUED' });
  });
});
