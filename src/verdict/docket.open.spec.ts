import { fakeVerdict, type FakeVerdict } from '../../test/helpers/fakeVerdict.js';

const repo = 'acme/intake-open';
const otherRepo = 'acme/intake-open-other';

let verdict: FakeVerdict;
let lastPrNumber = 0;

beforeAll(async () => {
  verdict = await fakeVerdict();
});

afterAll(async () => {
  await verdict.prisma.case.deleteMany({ where: { repo: { in: [repo, otherRepo] } } });
  await verdict.close();
});

const at = (seconds: number) => new Date(Date.UTC(2030, 0, 1, 0, 0, seconds));

// Every test takes its own pull request, so none sees another's cases.
const newPullRequest = () => {
  lastPrNumber += 1;

  return {
    repo,
    prNumber: lastPrNumber,
    baseRef: 'main',
    headRef: 'feature',
    baseSha: 'b'.repeat(40),
    headSha: 'a'.repeat(40),
    prTitle: 'Title',
    prBody: 'Body',
    prUpdatedAt: at(10),
    installationId: 456n,
  };
};

const openedCase = {
  caseId: expect.any(Number),
  createdAt: expect.any(Date),
  startAfter: expect.any(Date),
};

describe('DocketService.openCase on a first event', () => {
  it('creates a QUEUED case holding every field it was given', async () => {
    const event = newPullRequest();

    const opened = await verdict.docket.openCase(event);

    expect(opened).toStrictEqual(openedCase);
    const { caseId } = opened as { caseId: number };
    await expect(verdict.docket.load(caseId)).resolves.toMatchObject({
      ...event,
      status: 'QUEUED',
    });
  });
});

const running = ['QUEUED', 'IN_PROGRESS', 'RETRY_WAIT', 'AWAITING_JUDGE'] as const;
const resolved = ['RESOLVED_APPROVED', 'RESOLVED_CHANGES_REQUESTED', 'RESOLVED_COMMENTED'] as const;

type Event = ReturnType<typeof newPullRequest>;

const caseOf = (event: Event, data: object = {}) => verdict.createCase({ ...event, ...data });

const casesOf = (event: Event) =>
  verdict.prisma.case.findMany({
    where: { repo: event.repo, prNumber: event.prNumber },
    orderBy: { id: 'asc' },
  });

const statusesOf = async (event: Event) => (await casesOf(event)).map(({ status }) => status);

describe('DocketService.openCase when the pull request has moved on', () => {
  it.each(
    running.flatMap((status) => [
      [status, 'headSha', { headSha: 'c'.repeat(40) }] as const,
      [status, 'baseRef', { baseRef: 'release' }] as const,
    ])
  )('supersedes a %s case on another %s and creates one', async (status, _field, change) => {
    const event = newPullRequest();
    await caseOf(event, { status });

    await expect(verdict.docket.openCase({ ...event, ...change })).resolves.toStrictEqual(
      openedCase
    );

    await expect(statusesOf(event)).resolves.toStrictEqual(['SUPERSEDED', 'QUEUED']);
  });
});

describe('DocketService.openCase next to other cases', () => {
  it('creates nothing when only the baseSha is another one', async () => {
    const event = newPullRequest();
    await caseOf(event);

    await expect(
      verdict.docket.openCase({ ...event, baseSha: 'd'.repeat(40) })
    ).resolves.toStrictEqual({ ignored: 'this commit already has a case' });

    await expect(statusesOf(event)).resolves.toStrictEqual(['QUEUED']);
  });

  it.each([
    ['pull request', { prNumber: 100_000 }],
    ['repository', { repo: otherRepo }],
  ])('leaves a case of another %s as it is', async (_what, change) => {
    const event = newPullRequest();
    const other = await caseOf({ ...event, ...change });
    const before = await verdict.docket.load(other);

    await verdict.docket.openCase({ ...event, headSha: 'c'.repeat(40) });

    await expect(verdict.docket.load(other)).resolves.toStrictEqual(before);
  });
});

describe('DocketService.openCase on a commit that has a case', () => {
  it.each([...running, ...resolved])(
    'creates nothing and moves a %s case to the installation of the event',
    async (status) => {
      const event = newPullRequest();
      const id = await caseOf(event, { status, currentTurn: 2 });

      await expect(
        verdict.docket.openCase({ ...event, installationId: 789n, prUpdatedAt: at(11) })
      ).resolves.toStrictEqual({ ignored: 'this commit already has a case' });

      await expect(casesOf(event)).resolves.toMatchObject([
        { id, status, currentTurn: 2, installationId: 789n, prUpdatedAt: at(11) },
      ]);
    }
  );

  it('gives the installation of the event to a case without one', async () => {
    const event = newPullRequest();
    await caseOf(event, { installationId: null });

    await verdict.docket.openCase(event);

    await expect(casesOf(event)).resolves.toMatchObject([{ installationId: 456n }]);
  });

  it.each(['FAILED_PERMANENT', 'SUPERSEDED'] as const)(
    'creates a case next to a %s one',
    async (status) => {
      const event = newPullRequest();
      await caseOf(event, { status });

      await expect(
        verdict.docket.openCase({ ...event, installationId: 789n })
      ).resolves.toStrictEqual(openedCase);

      await expect(casesOf(event)).resolves.toMatchObject([
        { status, installationId: 456n },
        { status: 'QUEUED', installationId: 789n },
      ]);
    }
  );
});

describe('DocketService.openCase on a commit reviewed before the last one', () => {
  it('creates a case again when asked to', async () => {
    const event = newPullRequest();
    await caseOf(event, { status: 'RESOLVED_APPROVED' });
    await caseOf({ ...event, headSha: 'c'.repeat(40) }, { status: 'RESOLVED_APPROVED' });

    await expect(verdict.docket.openCase(event, { isRequested: true })).resolves.toStrictEqual(
      openedCase
    );

    await expect(statusesOf(event)).resolves.toStrictEqual([
      'RESOLVED_APPROVED',
      'RESOLVED_APPROVED',
      'QUEUED',
    ]);
  });
});

const outdated = { ignored: 'a newer event of this pull request was already handled' };

describe('DocketService.openCase on events that arrive out of order', () => {
  it.each([
    ['another commit', { headSha: 'c'.repeat(40) }],
    ['the same commit', {}],
  ])(
    'changes nothing for an event of %s one second older than the last one',
    async (_what, change) => {
      const event = newPullRequest();
      await caseOf(event);
      const before = await casesOf(event);

      await expect(
        verdict.docket.openCase({ ...event, ...change, installationId: 789n, prUpdatedAt: at(9) })
      ).resolves.toStrictEqual(outdated);

      await expect(casesOf(event)).resolves.toStrictEqual(before);
    }
  );
});

describe('DocketService.openCase on an event of the same second', () => {
  it('goes on', async () => {
    const event = newPullRequest();
    await caseOf(event);

    await expect(
      verdict.docket.openCase({ ...event, headSha: 'c'.repeat(40) })
    ).resolves.toStrictEqual(openedCase);

    await expect(statusesOf(event)).resolves.toStrictEqual(['SUPERSEDED', 'QUEUED']);
  });
});

describe('DocketService.openCase after a repeated commit', () => {
  it('ignores a late event from between the two events of that commit', async () => {
    const event = newPullRequest();
    await verdict.docket.openCase({ ...event, prUpdatedAt: at(1) });
    await verdict.docket.openCase({ ...event, prUpdatedAt: at(3) });

    await expect(
      verdict.docket.openCase({ ...event, headSha: 'c'.repeat(40), prUpdatedAt: at(2) })
    ).resolves.toStrictEqual(outdated);

    await expect(statusesOf(event)).resolves.toStrictEqual(['QUEUED']);
  });
});

describe('DocketService.openCase on a case without an event time', () => {
  it('never finds the event outdated', async () => {
    const event = newPullRequest();
    await caseOf(event, { prUpdatedAt: null });

    await expect(
      verdict.docket.openCase({ ...event, headSha: 'c'.repeat(40), prUpdatedAt: at(0) })
    ).resolves.toStrictEqual(openedCase);
  });
});

describe('DocketService.openCase next to a running case older than the match', () => {
  it('supersedes it and keeps the match', async () => {
    const event = newPullRequest();
    await caseOf({ ...event, headSha: 'c'.repeat(40) }, { status: 'IN_PROGRESS' });
    await caseOf(event);

    await verdict.docket.openCase(event);

    await expect(statusesOf(event)).resolves.toStrictEqual(['SUPERSEDED', 'QUEUED']);
  });
});

describe('DocketService.openCase called twice at once', () => {
  // Connecting on the first query would let one call finish before the other reads.
  beforeAll(async () => {
    await verdict.prisma.$connect();
  });

  it('gives one commit one case', async () => {
    const event = newPullRequest();

    const opened = await Promise.all([
      verdict.docket.openCase(event),
      verdict.docket.openCase(event),
    ]);

    expect(opened).toStrictEqual([openedCase, { ignored: 'this commit already has a case' }]);
    await expect(statusesOf(event)).resolves.toStrictEqual(['QUEUED']);
  });
});

const changed = (event: Event, prUpdatedAt = at(11)) => ({
  ...event,
  headSha: 'c'.repeat(40),
  prUpdatedAt,
});

describe('DocketService.openCase after a verdict', () => {
  it('opens nothing for a new commit and makes the latest push set when the hint is due', async () => {
    const event = newPullRequest();
    const id = await caseOf(event, { status: 'RESOLVED_APPROVED' });

    const first = await verdict.docket.openCase(changed(event), { delaySeconds: 60 });
    const second = await verdict.docket.openCase(changed(event, at(12)), { delaySeconds: 120 });

    expect(first).toStrictEqual({ caseId: id, hintDueAt: expect.any(Date) });
    const [reviewed, ...others] = await casesOf(event);
    expect(others).toStrictEqual([]);
    expect(reviewed.hintDueAt).toStrictEqual((second as { hintDueAt: Date }).hintDueAt);
    await expect(verdict.docket.takeHint(id)).resolves.toBe(false);
  });

  it('hints once', async () => {
    const event = newPullRequest();
    const id = await caseOf(event, { status: 'RESOLVED_APPROVED' });
    await verdict.docket.openCase(changed(event));

    await expect(verdict.docket.takeHint(id)).resolves.toBe(true);
    await expect(verdict.docket.openCase(changed(event, at(12)))).resolves.toStrictEqual({
      ignored: 'a new review starts only on request',
    });
    await expect(verdict.docket.takeHint(id)).resolves.toBe(false);
  });

  it('drops the hint when the reviewed commit is back', async () => {
    const event = newPullRequest();
    await caseOf(event, { status: 'RESOLVED_APPROVED' });
    await verdict.docket.openCase(changed(event));

    await verdict.docket.openCase({ ...event, prUpdatedAt: at(12) });

    await expect(casesOf(event)).resolves.toMatchObject([{ hintDueAt: null }]);
  });

  it('restarts a requested review on a push, and repeats no request', async () => {
    const event = newPullRequest();
    await caseOf(event, { status: 'RESOLVED_APPROVED' });
    await verdict.docket.openCase(event, { isRequested: true });

    await expect(verdict.docket.openCase(event, { isRequested: true })).resolves.toStrictEqual({
      ignored: 'this commit already has a case',
    });
    await expect(verdict.docket.openCase(changed(event))).resolves.toStrictEqual(openedCase);

    await expect(casesOf(event)).resolves.toMatchObject([
      { status: 'RESOLVED_APPROVED' },
      { status: 'SUPERSEDED' },
      { status: 'QUEUED', isRequested: true },
    ]);
  });

  it('restarts a review that a run had already cut off', async () => {
    const event = newPullRequest();
    await caseOf(event, { status: 'RESOLVED_APPROVED' });
    await caseOf(event, { status: 'SUPERSEDED' });

    await expect(verdict.docket.openCase(changed(event))).resolves.toStrictEqual(openedCase);
  });
});
