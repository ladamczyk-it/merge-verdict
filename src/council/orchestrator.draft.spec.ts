import { Logger } from '@nestjs/common';
import { jest } from '@jest/globals';

import { RetryableError } from '#src/common/retryable-error.js';
import { UnreviewableError } from '#src/common/unreviewable-error.js';
import { noticeText } from '#src/council/comments.js';
import { GitHubError } from '#src/github/github-error.js';

import {
  claim,
  claimsAnswer,
  defense,
  evaluation,
  facts,
  fakeCouncil,
  verdict,
  whenPosting,
} from '../../test/helpers/fakeCouncil.js';

let council: Awaited<ReturnType<typeof fakeCouncil>>;

beforeEach(async () => {
  council = await fakeCouncil();
});

// Its cases come from `openCase`, which `close` does not delete.
const repo = 'acme/draft-events';

afterEach(async () => {
  await council.prisma.case.deleteMany({ where: { repo } });
  await council.close();
});

const headSha = 'a'.repeat(40);
const otherSha = 'c'.repeat(40);
const updatedAt = '2026-12-24T10:00:00Z';

/** What GitHub now says of the pull request; by default it is as the case has it. */
const moveOn = (fields: { isDraft?: boolean; headRefOid?: string; updatedAt?: string }) => {
  council.github.pullRequest = { isDraft: false, headRefOid: headSha, updatedAt, ...fields };
};

/** Answers that a run which goes on would use. */
const queueReview = () => council.answers.push(claimsAnswer(), verdict('Done.'));

/** A case whose one claim the judge sustains, so a reply comes before the review. */
const createDisputedCase = async () => {
  council.config.max_turns = 3;
  council.answers.push(
    claimsAnswer(claim('Only')),
    defense(['C1', 'DEFENDED']),
    evaluation(['C1', 'UPHELD']),
    verdict('It stands.', ['C1', 'SUSTAINED'])
  );

  return council.createCase();
};

const repliesHolding = (text: string) =>
  council.github.threads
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
});

const openCase = async (time: string) => {
  const opened = await council.docket.openCase(event(time));

  return (opened as { caseId: number }).caseId;
};

const later = '2026-12-24T10:05:00Z';

/** A `ready_for_review` event of the same commit arrives just before the case would be ended. */
const readyDuringTheStop = () => {
  const supersede = council.docket.supersedeCase.bind(council.docket);

  return jest.spyOn(council.docket, 'supersedeCase').mockImplementationOnce(async (...args) => {
    await council.docket.openCase(event(later));
    moveOn({ updatedAt: later });

    return supersede(...args);
  });
};

const statusOf = async (id: number) => (await council.docket.load(id))?.status;

const expectNothingDone = async (id: number) => {
  await expect(statusOf(id)).resolves.toBe('SUPERSEDED');
  expect(council.git.checkout).not.toHaveBeenCalled();
  expect(council.calls).toStrictEqual([]);
  expect(council.github.posts()).toStrictEqual([]);
};

describe('a pull request that moved on before the run', () => {
  it.each([
    ['is a draft', { isDraft: true }],
    ['has another head', { headRefOid: otherSha }],
  ])('ends the case with nothing done when it %s', async (_how, state) => {
    moveOn(state);
    const id = await council.createCase();
    queueReview();

    await expect(council.orchestrator.run(id)).resolves.toBeUndefined();

    await expectNothingDone(id);
  });
});

describe('a pull request that becomes a draft during the run', () => {
  it("gets no thread for the prosecutor's claim, and the attorney is not asked", async () => {
    const id = await council.createCase();
    council.answers.push(
      () => {
        moveOn({ isDraft: true });
        return Promise.resolve(claimsAnswer(claim('Only')));
      },
      defense(['C1', 'CONCEDED'])
    );

    await council.orchestrator.run(id);

    expect(council.github.posts()).toStrictEqual([]);
    expect(council.calls).toHaveLength(1);
    await expect(statusOf(id)).resolves.toBe('SUPERSEDED');
    expect(council.git.remove.mock.calls).toStrictEqual([[council.clonePath]]);
  });

  it("gets the judge's reply being posted, and no review", async () => {
    const id = await createDisputedCase();
    whenPosting('C1: SUSTAINED', () => moveOn({ isDraft: true }));

    await council.orchestrator.run(id);

    expect(repliesHolding('C1: SUSTAINED')).toHaveLength(1);
    expect(council.github.reviews).toStrictEqual([]);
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
    moveOn(state);
    const id = await council.createCase();

    await council.orchestrator.run(id);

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
    moveOn(state);
    const id = await council.createCase({ prUpdatedAt: new Date('2026-12-24T10:00:01Z') });
    queueReview();

    await expect(council.orchestrator.run(id)).rejects.toThrow(RetryableError);

    expect(council.calls).toStrictEqual([]);
    await expect(statusOf(id)).resolves.toBe('IN_PROGRESS');
  });
});

describe('an answer no older than the last event of the case', () => {
  it.each([updatedAt, '2026-12-24T09:59:59Z'])(
    'gets a ready pull request with the same head reviewed, with the case at %s',
    async (prUpdatedAt) => {
      const id = await council.createCase({ prUpdatedAt: new Date(prUpdatedAt) });
      queueReview();

      await council.orchestrator.run(id);

      expect(council.github.reviews).toHaveLength(1);
      await expect(statusOf(id)).resolves.toBe('RESOLVED_APPROVED');
    }
  );
});

describe('a ready_for_review event of the same commit during a stop', () => {
  const expectOneCase = async (id: number) => {
    await expect(council.prisma.case.findMany({ where: { repo } })).resolves.toMatchObject([
      { id, status: 'RESOLVED_APPROVED' },
    ]);
  };

  it('before turn 1 lets the same case go on', async () => {
    const id = await openCase(updatedAt);
    moveOn({ isDraft: true });
    const supersede = readyDuringTheStop();
    queueReview();

    await council.orchestrator.run(id);

    expect(supersede).toHaveBeenCalledTimes(1);
    await expectOneCase(id);
  });

  it('before the final review lets the case post one review and one reply', async () => {
    council.config.max_turns = 3;
    const id = await openCase(updatedAt);
    council.answers.push(
      claimsAnswer(claim('Only')),
      defense(['C1', 'DEFENDED']),
      evaluation(['C1', 'UPHELD']),
      verdict('It stands.', ['C1', 'SUSTAINED'])
    );
    whenPosting('C1: SUSTAINED', () => moveOn({ isDraft: true }));
    const supersede = readyDuringTheStop();

    await council.orchestrator.run(id);

    expect(supersede).toHaveBeenCalledTimes(1);
    expect(council.github.reviews).toHaveLength(1);
    expect(repliesHolding('C1: SUSTAINED')).toHaveLength(1);
    await expect(council.prisma.case.count({ where: { repo } })).resolves.toBe(1);
  });
});

describe('a case ended by someone else during a stop', () => {
  it('stops with nothing done and no line about the pull request', async () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    moveOn({ isDraft: true });
    const id = await council.createCase();
    const supersede = council.docket.supersedeCase.bind(council.docket);
    jest.spyOn(council.docket, 'supersedeCase').mockImplementationOnce(async (...args) => {
      await council.prisma.case.update({ where: { id }, data: { status: 'SUPERSEDED' } });

      return supersede(...args);
    });
    queueReview();

    await council.orchestrator.run(id);

    expect(log.mock.calls).toStrictEqual([[`case ${id} is over; stopping`]]);
    await expectNothingDone(id);
    log.mockRestore();
  });
});

describe('a new event after a stop', () => {
  it('creates a case that is shown the open claim of the stopped one', async () => {
    const id = await openCase(updatedAt);
    council.answers.push(claimsAnswer(claim('Counter is never reset')));
    await expect(council.orchestrator.run(id)).rejects.toThrow('no answer queued');
    moveOn({ isDraft: true });
    await council.orchestrator.run(id);
    await expect(statusOf(id)).resolves.toBe('SUPERSEDED');

    moveOn({ updatedAt: later });
    const nextId = await openCase(later);
    council.calls.length = 0;
    await expect(council.orchestrator.run(nextId)).rejects.toThrow('no answer queued');

    expect(nextId).toBeGreaterThan(id);
    expect(council.calls[0]).toMatchObject({
      task: 'claims',
      prompt: expect.stringContaining('Counter is never reset') as unknown,
    });
  });
});

describe('a state GitHub does not give', () => {
  it('rejects the run with nothing asked or posted', async () => {
    const id = await council.createCase();
    council.github.failGraphql('NOT_FOUND');
    queueReview();

    await expect(council.orchestrator.run(id)).rejects.toThrow(GitHubError);

    expect(council.calls).toStrictEqual([]);
    expect(council.github.posts()).toStrictEqual([]);
  });
});

describe('a diff that cannot be reviewed, of a pull request that became a draft', () => {
  it('still gets the notice', async () => {
    const id = await council.createCase();
    const unreviewable = new UnreviewableError('the diff is too large to review');
    council.git.checkout.mockImplementationOnce(() => {
      moveOn({ isDraft: true });
      return Promise.resolve(council.clonePath);
    });
    council.git.diff.mockRejectedValue(unreviewable);

    await expect(council.orchestrator.run(id)).rejects.toBe(unreviewable);

    expect(council.github.reviews.map(({ body }) => body)).toStrictEqual([
      expect.stringContaining(noticeText(id, unreviewable.message)),
    ]);
  });
});

describe('a run resumed between its COMMENT review and the close of the case', () => {
  it('ends the case of a draft and leaves the old blocking review', async () => {
    council.github.reviews.push({
      id: 'review-old',
      state: 'CHANGES_REQUESTED',
      viewerDidAuthor: true,
      fullDatabaseId: '1',
      body: 'The old block',
    });
    // No changed text and a file too large to read: the judge alone, ending in COMMENT.
    council.git.diff.mockResolvedValue({
      text: '',
      facts: { ...facts, coverage: { ...facts.coverage, too_large: 1 } },
      files: new Map(),
    });
    const id = await council.createCase();
    council.answers.push(verdict('Nothing found.'));
    council.github.failMutation();
    await expect(council.orchestrator.run(id)).rejects.toThrow(RetryableError);
    moveOn({ isDraft: true });

    await council.orchestrator.run(id);

    await expect(statusOf(id)).resolves.toBe('SUPERSEDED');
    expect(council.github.reviews.map(({ state }) => state)).toStrictEqual([
      'CHANGES_REQUESTED',
      'COMMENTED',
    ]);
  });
});
