import { fakeVerdict, type FakeVerdict } from '../../test/helpers/fakeVerdict.js';

import type { Prisma } from '#generated/prisma/client.js';
import type { CaseStatus } from '#generated/prisma/enums.js';

const repo = 'acme/history';
const otherRepo = 'acme/history-other';

let verdict: FakeVerdict;
let lastPrNumber = 0;

beforeAll(async () => {
  verdict = await fakeVerdict();
});

afterAll(async () => {
  await verdict.close();
});

// Every test takes its own pull request, so none sees another's cases.
const newPullRequest = () => {
  lastPrNumber += 1;

  return { repo, prNumber: lastPrNumber };
};

type PullRequest = ReturnType<typeof newPullRequest>;

const caseOf = (
  pullRequest: PullRequest,
  status: CaseStatus,
  data: Partial<Prisma.CaseCreateInput> = {}
) => verdict.createCase({ ...pullRequest, status, ...data });

const historyOf = async (pullRequest: PullRequest, id: number) => {
  const { lastSummary, cutOff } = await verdict.docket.loadHistory({ ...pullRequest, id });

  return { lastSummary: lastSummary?.id ?? null, cutOff: cutOff.map((found) => found.id) };
};

describe('DocketService.loadHistory', () => {
  it('returns the newest summarised case and the cases cut off after it, oldest first', async () => {
    const pullRequest = newPullRequest();
    await caseOf(pullRequest, 'RESOLVED_COMMENTED');
    const second = await caseOf(pullRequest, 'RESOLVED_CHANGES_REQUESTED');
    const third = await caseOf(pullRequest, 'SUPERSEDED');
    const fourth = await caseOf(pullRequest, 'FAILED_PERMANENT');
    const current = await caseOf(pullRequest, 'QUEUED');

    await expect(historyOf(pullRequest, current)).resolves.toStrictEqual({
      lastSummary: second,
      cutOff: [third, fourth],
    });
  });
});

describe('DocketService.loadHistory with a cut-off case older than the summary', () => {
  it('leaves it out', async () => {
    const pullRequest = newPullRequest();
    await caseOf(pullRequest, 'SUPERSEDED');
    const summary = await caseOf(pullRequest, 'RESOLVED_COMMENTED');
    const current = await caseOf(pullRequest, 'QUEUED');

    await expect(historyOf(pullRequest, current)).resolves.toStrictEqual({
      lastSummary: summary,
      cutOff: [],
    });
  });
});

describe('DocketService.loadHistory with an approved newest finished case', () => {
  it('takes it as the summary', async () => {
    const pullRequest = newPullRequest();
    await caseOf(pullRequest, 'RESOLVED_COMMENTED');
    const approved = await caseOf(pullRequest, 'RESOLVED_APPROVED');
    const current = await caseOf(pullRequest, 'QUEUED');

    await expect(historyOf(pullRequest, current)).resolves.toStrictEqual({
      lastSummary: approved,
      cutOff: [],
    });
  });
});

describe('DocketService.loadHistory without a case that was reviewed', () => {
  it('returns no summary and every cut-off case', async () => {
    const pullRequest = newPullRequest();
    const first = await caseOf(pullRequest, 'FAILED_PERMANENT');
    const second = await caseOf(pullRequest, 'SUPERSEDED');
    const current = await caseOf(pullRequest, 'QUEUED');

    await expect(historyOf(pullRequest, current)).resolves.toStrictEqual({
      lastSummary: null,
      cutOff: [first, second],
    });
  });
});

describe('DocketService.loadHistory next to a case that is still running', () => {
  it.each(['QUEUED', 'IN_PROGRESS', 'RETRY_WAIT', 'AWAITING_JUDGE'] as const)(
    'ignores a %s case',
    async (status) => {
      const pullRequest = newPullRequest();
      await caseOf(pullRequest, status);
      const current = await caseOf(pullRequest, 'QUEUED');

      await expect(historyOf(pullRequest, current)).resolves.toStrictEqual({
        lastSummary: null,
        cutOff: [],
      });
    }
  );
});

describe('DocketService.loadHistory next to cases that are not earlier ones', () => {
  it('ignores another repository, another pull request and a higher id', async () => {
    const pullRequest = newPullRequest();
    const elsewhere = [
      { ...pullRequest, repo: otherRepo },
      { ...pullRequest, prNumber: 100_000 },
    ];

    for (const other of elsewhere) {
      await caseOf(other, 'RESOLVED_COMMENTED');
      await caseOf(other, 'SUPERSEDED');
    }

    const current = await caseOf(pullRequest, 'QUEUED');
    await caseOf(pullRequest, 'RESOLVED_COMMENTED');
    await caseOf(pullRequest, 'SUPERSEDED');

    await expect(historyOf(pullRequest, current)).resolves.toStrictEqual({
      lastSummary: null,
      cutOff: [],
    });
  });
});

const claim = (code: string) => ({
  code,
  filePath: 'src/a.ts',
  severity: 'NIT',
  title: `Title of ${code}`,
  objection: `Objection of ${code}`,
});

const parts = {
  claims: { create: [claim('C2'), claim('C1')] },
  events: {
    create: [2, 1].map((turn) => ({ turn, role: 'PROSECUTOR' as const, payload: { turn } })),
  },
};

describe('DocketService.loadHistory on cases with claims and events', () => {
  it('returns the claims by id and the events by turn', async () => {
    const pullRequest = newPullRequest();
    await caseOf(pullRequest, 'RESOLVED_COMMENTED', parts);
    await caseOf(pullRequest, 'SUPERSEDED', parts);
    const current = await caseOf(pullRequest, 'QUEUED');

    const { lastSummary, cutOff } = await verdict.docket.loadHistory({
      ...pullRequest,
      id: current,
    });

    for (const found of [lastSummary, ...cutOff]) {
      expect(found?.claims.map(({ code }) => code)).toStrictEqual(['C2', 'C1']);
      expect(found?.events.map(({ turn }) => turn)).toStrictEqual([1, 2]);
    }

    expect(cutOff).toHaveLength(1);
  });
});

describe('DocketService.saveTurn with a claim carried from an earlier case', () => {
  it('stores what the claim was created with', async () => {
    const carried = {
      ...claim('C1'),
      startLine: 10,
      endLine: 12,
      subjectType: 'line',
      status: 'DISMISSED' as const,
      followUpStatus: 'FIXED' as const,
      isFixOnly: true,
      isExistingThread: true,
      githubThreadId: 'PRRT_1',
      githubRootCommentId: 3000000001n,
    };
    const caseId = await caseOf(newPullRequest(), 'IN_PROGRESS');

    await verdict.docket.saveTurn(caseId, {
      turn: 1,
      role: 'PROSECUTOR',
      nextRole: 'ATTORNEY',
      payload: { claims: [] },
      newClaims: [carried],
    });

    const loaded = await verdict.docket.load(caseId);
    expect(loaded?.claims).toMatchObject([carried]);
  });
});
