import { Logger } from '@nestjs/common';
import { jest } from '@jest/globals';

import { RetryableError } from '#src/common/retryable-error.js';
import { UnreviewableError } from '#src/common/unreviewable-error.js';
import { noticeText } from '#src/verdict/comments.js';
import { GitHubError } from '#src/github/github-error.js';

import {
  claim,
  claimsAnswer,
  defense,
  evaluation,
  facts,
  fakeVerdict,
  verdict,
  whenPosting,
} from '../../test/helpers/fakeVerdict.js';

let court: Awaited<ReturnType<typeof fakeVerdict>>;

beforeEach(async () => {
  court = await fakeVerdict();
});

// Its cases come from `openCase`, which `close` does not delete.
const repo = 'acme/draft-events';

afterEach(async () => {
  await court.prisma.case.deleteMany({ where: { repo } });
  await court.close();
});

const headSha = 'a'.repeat(40);
const otherSha = 'c'.repeat(40);
const updatedAt = '2026-12-24T10:00:00Z';

/** What GitHub now says of the pull request; by default it is as the case has it. */
const setPullRequestState = (fields: {
  isDraft?: boolean;
  headRefOid?: string;
  updatedAt?: string;
}) => {
  court.github.pullRequest = { isDraft: false, headRefOid: headSha, updatedAt, ...fields };
};

/** Answers that a run which goes on would use. */
const queueReview = () => court.answers.push(claimsAnswer(), verdict('Done.'));

/** A case whose one claim the judge sustains, so a reply comes before the review. */
const createDisputedCase = async (create = () => court.createCase()) => {
  court.config.max_turns = 3;
  court.answers.push(
    claimsAnswer(claim('Only')),
    defense(['C1', 'DEFENDED']),
    evaluation(['C1', 'UPHELD']),
    verdict('It stands.', ['C1', 'SUSTAINED'])
  );

  return create();
};

const repliesHolding = (text: string) =>
  court.github.threads
    .flatMap(({ comments }) => comments)
    .filter(({ body }) => body.includes(text));

const event = (time: string) => ({
  repo,
  prNumber: 7,
  baseRef: 'main',
  headRef: 'feature',
  baseSha: 'b'.repeat(40),
  headSha,
  prTitle: 'Title',
  prBody: '',
  prUpdatedAt: new Date(time),
  installationId: 456n,
});

const openCase = async (time: string) => {
  const opened = await court.docket.openCase(event(time));

  return (opened as { caseId: number }).caseId;
};

const later = '2026-12-24T10:05:00Z';

const beforeTheCaseEnds = (action: () => Promise<unknown>) => {
  const supersede = court.docket.supersedeCase.bind(court.docket);

  return jest.spyOn(court.docket, 'supersedeCase').mockImplementationOnce(async (...args) => {
    await action();

    return supersede(...args);
  });
};

/** A `ready_for_review` event of the same commit arrives just before the case would be ended. */
const readyDuringTheStop = () =>
  beforeTheCaseEnds(async () => {
    await court.docket.openCase(event(later));
    setPullRequestState({ updatedAt: later });
  });

const statusOf = async (id: number) => (await court.docket.load(id))?.status;

const expectNothingDone = async (id: number) => {
  await expect(statusOf(id)).resolves.toBe('SUPERSEDED');
  expect(court.git.checkout).not.toHaveBeenCalled();
  expect(court.calls).toStrictEqual([]);
  expect(court.github.posts()).toStrictEqual([]);
};

describe('a pull request that moved on before the run', () => {
  it.each([
    ['is a draft', { isDraft: true }],
    ['has another head', { headRefOid: otherSha }],
  ])('ends the case with nothing done when it %s', async (_how, state) => {
    setPullRequestState(state);
    const id = await court.createCase();
    queueReview();

    await expect(court.orchestrator.run(id)).resolves.toBeUndefined();

    await expectNothingDone(id);
  });
});

describe('a pull request that becomes a draft during the run', () => {
  it("gets no thread for the prosecutor's claim, and the attorney is not asked", async () => {
    const id = await court.createCase();
    court.answers.push(
      () => {
        setPullRequestState({ isDraft: true });
        return Promise.resolve(claimsAnswer(claim('Only')));
      },
      defense(['C1', 'CONCEDED'])
    );

    await court.orchestrator.run(id);

    expect(court.github.posts()).toStrictEqual([]);
    expect(court.calls).toHaveLength(1);
    await expect(statusOf(id)).resolves.toBe('SUPERSEDED');
    expect(court.git.remove.mock.calls).toStrictEqual([[court.clonePath]]);
  });

  it("gets the judge's reply being posted, and no review", async () => {
    const id = await createDisputedCase();
    whenPosting('C1: SUSTAINED', () => setPullRequestState({ isDraft: true }));

    await court.orchestrator.run(id);

    expect(repliesHolding('C1: SUSTAINED')).toHaveLength(1);
    expect(court.github.reviews).toStrictEqual([]);
    await expect(statusOf(id)).resolves.toBe('SUPERSEDED');
  });
});

describe('the log of a stop', () => {
  it.each([
    ['a draft', { isDraft: true }, 'the pull request is a draft'],
    [
      'a draft with another head',
      { isDraft: true, headRefOid: otherSha },
      'the pull request is a draft',
    ],
    ['another head', { headRefOid: otherSha }, 'the pull request has another head commit'],
  ])('gives the case id and the reason once for %s', async (_what, state, reason) => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    setPullRequestState(state);
    const id = await court.createCase();

    await court.orchestrator.run(id);

    expect(log.mock.calls).toStrictEqual([
      [expect.stringMatching(new RegExp(`case ${id}\\b.*${reason}`))],
      [`case ${id} is over; stopping`],
    ]);
    log.mockRestore();
  });
});

describe('an answer older than the last event of the case', () => {
  it.each([
    ['a draft', { isDraft: true }],
    ['ready with the same head', {}],
    ['ready with another head', { headRefOid: otherSha }],
  ])('is tried again, when it shows %s', async (_what, state) => {
    setPullRequestState(state);
    const id = await court.createCase({ prUpdatedAt: new Date('2026-12-24T10:00:01Z') });
    queueReview();

    await expect(court.orchestrator.run(id)).rejects.toThrow(RetryableError);

    expect(court.calls).toStrictEqual([]);
    await expect(statusOf(id)).resolves.toBe('IN_PROGRESS');
  });
});

describe('an answer no older than the last event of the case', () => {
  it.each([updatedAt, '2026-12-24T09:59:59Z'])(
    'gets a ready pull request with the same head reviewed, with the case at %s',
    async (prUpdatedAt) => {
      const id = await court.createCase({ prUpdatedAt: new Date(prUpdatedAt) });
      queueReview();

      await court.orchestrator.run(id);

      expect(court.github.reviews).toHaveLength(1);
      await expect(statusOf(id)).resolves.toBe('RESOLVED_APPROVED');
    }
  );
});

describe('a ready_for_review event of the same commit during a stop', () => {
  const expectOneCase = async (id: number) => {
    await expect(court.prisma.case.findMany({ where: { repo } })).resolves.toMatchObject([
      { id, status: 'RESOLVED_APPROVED' },
    ]);
  };

  it('before turn 1 lets the same case go on', async () => {
    const id = await openCase(updatedAt);
    setPullRequestState({ isDraft: true });
    const supersede = readyDuringTheStop();
    queueReview();

    await court.orchestrator.run(id);

    expect(supersede).toHaveBeenCalledTimes(1);
    await expectOneCase(id);
  });

  it('before the final review lets the case post one review and one reply', async () => {
    const id = await createDisputedCase(() => openCase(updatedAt));
    whenPosting('C1: SUSTAINED', () => setPullRequestState({ isDraft: true }));
    const supersede = readyDuringTheStop();

    await court.orchestrator.run(id);

    expect(supersede).toHaveBeenCalledTimes(1);
    expect(court.github.reviews).toHaveLength(1);
    expect(repliesHolding('C1: SUSTAINED')).toHaveLength(1);
    await expect(court.prisma.case.count({ where: { repo } })).resolves.toBe(1);
  });
});

describe('a case ended by someone else during a stop', () => {
  it('stops with nothing done and no line about the pull request', async () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    setPullRequestState({ isDraft: true });
    const id = await court.createCase();
    beforeTheCaseEnds(() =>
      court.prisma.case.update({ where: { id }, data: { status: 'SUPERSEDED' } })
    );
    queueReview();

    await court.orchestrator.run(id);

    expect(log.mock.calls).toStrictEqual([[`case ${id} is over; stopping`]]);
    await expectNothingDone(id);
    log.mockRestore();
  });
});

describe('a new event after a stop', () => {
  it('creates a case that is shown the open claim of the stopped one', async () => {
    const id = await openCase(updatedAt);
    court.answers.push(claimsAnswer(claim('Counter is never reset')));
    await expect(court.orchestrator.run(id)).rejects.toThrow('no answer queued');
    setPullRequestState({ isDraft: true });
    await court.orchestrator.run(id);
    await expect(statusOf(id)).resolves.toBe('SUPERSEDED');

    setPullRequestState({ updatedAt: later });
    const nextId = await openCase(later);
    court.calls.length = 0;
    await expect(court.orchestrator.run(nextId)).rejects.toThrow('no answer queued');

    expect(nextId).toBeGreaterThan(id);
    expect(court.calls[0]).toMatchObject({
      task: 'claims',
      prompt: expect.stringContaining('Counter is never reset') as unknown,
    });
  });
});

describe('a state GitHub does not give', () => {
  it('rejects the run with nothing asked or posted', async () => {
    const id = await court.createCase();
    court.github.failGraphql('NOT_FOUND');
    queueReview();

    await expect(court.orchestrator.run(id)).rejects.toThrow(GitHubError);

    expect(court.calls).toStrictEqual([]);
    expect(court.github.posts()).toStrictEqual([]);
  });
});

describe('a diff that cannot be reviewed, of a pull request that became a draft', () => {
  it('still gets the notice', async () => {
    const id = await court.createCase();
    const unreviewable = new UnreviewableError('the diff is too large to review');
    court.git.checkout.mockImplementationOnce(() => {
      setPullRequestState({ isDraft: true });
      return Promise.resolve(court.clonePath);
    });
    court.git.diff.mockRejectedValue(unreviewable);

    await expect(court.orchestrator.run(id)).rejects.toBe(unreviewable);

    expect(court.github.reviews.map(({ body }) => body)).toStrictEqual([
      expect.stringContaining(noticeText(id, unreviewable.message)),
    ]);
  });
});

describe('a run resumed between its COMMENT review and the close of the case', () => {
  it('ends the case of a draft and leaves the old blocking review', async () => {
    court.github.reviews.push({
      id: 'review-old',
      state: 'CHANGES_REQUESTED',
      viewerDidAuthor: true,
      fullDatabaseId: '1',
      body: 'The old block',
    });
    // No changed text and a file too large to read: the judge alone, ending in COMMENT.
    court.git.diff.mockResolvedValue({
      text: '',
      facts: { ...facts, coverage: { ...facts.coverage, too_large: 1 } },
      files: new Map(),
    });
    const id = await court.createCase();
    court.answers.push(verdict('Nothing found.'));
    court.github.failMutation();
    await expect(court.orchestrator.run(id)).rejects.toThrow(RetryableError);
    setPullRequestState({ isDraft: true });

    await court.orchestrator.run(id);

    await expect(statusOf(id)).resolves.toBe('SUPERSEDED');
    expect(court.github.reviews.map(({ state }) => state)).toStrictEqual([
      'CHANGES_REQUESTED',
      'COMMENTED',
    ]);
  });
});
