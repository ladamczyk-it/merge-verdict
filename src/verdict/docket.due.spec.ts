import { fakeVerdict, type FakeVerdict } from '../../test/helpers/fakeVerdict.js';
import { minutesAgo, secondsFromNow } from '../../test/helpers/time.js';

let verdict: FakeVerdict;

beforeAll(async () => {
  verdict = await fakeVerdict();
});

afterAll(async () => {
  await verdict.close();
});

// The database is shared, so only this spec's cases are looked at.
const dueAmong = async (ids: number[]) =>
  (await verdict.docket.dueCaseIds()).filter((id) => ids.includes(id));

describe('DocketService.dueCaseIds', () => {
  it('gives a RETRY_WAIT case only when its retry time has passed', async () => {
    const passed = await verdict.createCase({
      status: 'RETRY_WAIT',
      nextRetryAt: secondsFromNow(-5),
    });
    const ahead = await verdict.createCase({
      status: 'RETRY_WAIT',
      nextRetryAt: secondsFromNow(5),
    });
    const unset = await verdict.createCase({ status: 'RETRY_WAIT', nextRetryAt: null });

    await expect(dueAmong([passed, ahead, unset])).resolves.toStrictEqual([passed]);
  });
});

const running = ['IN_PROGRESS', 'AWAITING_JUDGE'] as const;

describe('DocketService.dueCaseIds on a case somebody has taken', () => {
  it.each(running)('gives a %s case only when its lock is 10 minutes old', async (status) => {
    const stale = await verdict.createCase({ status, lockedAt: minutesAgo(10, 5) });
    const fresh = await verdict.createCase({ status, lockedAt: minutesAgo(9, 55) });

    await expect(dueAmong([stale, fresh])).resolves.toStrictEqual([stale]);
  });
});

describe('DocketService.dueCaseIds on a stale case that has used its retries', () => {
  it.each(running)('gives a %s case with 10 retries', async (status) => {
    const id = await verdict.createCase({ status, retryCount: 10, lockedAt: minutesAgo(10, 5) });

    await expect(dueAmong([id])).resolves.toStrictEqual([id]);
  });
});

describe('DocketService.dueCaseIds on a QUEUED case', () => {
  it('gives it whatever its age', async () => {
    const old = await verdict.createCase({ updatedAt: minutesAgo(60) });
    const fresh = await verdict.createCase();

    await expect(dueAmong([old, fresh])).resolves.toStrictEqual([old, fresh]);
  });
});

describe('DocketService.dueCaseIds on a case that is over', () => {
  it.each([
    'SUPERSEDED',
    'RESOLVED_APPROVED',
    'RESOLVED_CHANGES_REQUESTED',
    'RESOLVED_COMMENTED',
    'FAILED_PERMANENT',
  ] as const)('leaves out a %s case with every date an hour old', async (status) => {
    const hourAgo = minutesAgo(60);
    const id = await verdict.createCase({
      status,
      createdAt: hourAgo,
      updatedAt: hourAgo,
      lockedAt: hourAgo,
      nextRetryAt: hourAgo,
      resolvedAt: hourAgo,
    });

    await expect(dueAmong([id])).resolves.toStrictEqual([]);
  });
});

describe('DocketService.dueCaseIds with several cases due', () => {
  it('gives the ids in ascending order', async () => {
    const lower = await verdict.createCase({
      status: 'RETRY_WAIT',
      nextRetryAt: minutesAgo(0, 5),
    });
    const higher = await verdict.createCase({
      status: 'RETRY_WAIT',
      nextRetryAt: minutesAgo(60),
    });

    await expect(dueAmong([higher, lower])).resolves.toStrictEqual([lower, higher]);
  });
});
