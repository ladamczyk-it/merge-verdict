import { Logger } from '@nestjs/common';
import { jest } from '@jest/globals';

import { RetryableError } from '#src/common/retryable-error.js';
import { UnreviewableError } from '#src/common/unreviewable-error.js';

import { noticeText } from './comments.js';

import {
  beforeEachPost,
  claim,
  claimsAnswer,
  defense,
  facts,
  fakeVerdict,
  verdict,
} from '../../test/helpers/fakeVerdict.js';

import type { CaseStatus } from '#generated/prisma/enums.js';

let court: Awaited<ReturnType<typeof fakeVerdict>>;

beforeEach(async () => {
  court = await fakeVerdict();
  court.github.reviews.push({
    id: 'review-old',
    state: 'CHANGES_REQUESTED',
    viewerDidAuthor: true,
    fullDatabaseId: '1',
    body: 'The old block',
  });
});

afterEach(async () => {
  await court.close();
});

/** A case with no changed text, so only the judge runs; a file too large to read bars approval. */
const createCaseWithoutDiff = async (tooLarge: number) => {
  court.git.diff.mockResolvedValue({
    text: '',
    facts: { ...facts, coverage: { ...facts.coverage, too_large: tooLarge } },
    files: new Map(),
  });
  court.answers.push(verdict('Nothing found.'));

  return court.createCase();
};

/** The variables of each dismissal GitHub got. */
const dismissals = () =>
  court.github.requests
    .map(({ body }) => body as { query?: string; variables?: object } | undefined)
    .filter((body) => body?.query?.includes('dismissPullRequestReview('))
    .map((body) => body?.variables);

const dismissalOf = (caseId: number) => ({
  reviewId: 'review-old',
  message: `Superseded by Case ${caseId}`,
});

/** What became of the old block, and of the case that ran. */
const outcome = async (caseId: number) => ({
  dismissals: dismissals(),
  oldReview: court.github.reviews[0].state,
  status: (await court.docket.load(caseId))?.status,
});

const kept = (status: CaseStatus) => ({
  dismissals: [],
  oldReview: 'CHANGES_REQUESTED',
  status,
});

describe("the court's old blocking review", () => {
  it('is dismissed when the case ends in COMMENT', async () => {
    const id = await createCaseWithoutDiff(1);

    await court.orchestrator.run(id);

    expect(dismissals()).toStrictEqual([dismissalOf(id)]);
    expect(court.github.reviews.map(({ state }) => state)).toStrictEqual([
      'DISMISSED',
      'COMMENTED',
    ]);
  });

  it('stays when the case ends in REQUEST_CHANGES', async () => {
    const id = await court.createCase();
    court.answers.push(
      claimsAnswer(claim('Only', { severity: 'BLOCKER' })),
      defense(['C1', 'CONCEDED']),
      verdict('It stands.')
    );

    await court.orchestrator.run(id);

    await expect(outcome(id)).resolves.toStrictEqual(kept('RESOLVED_CHANGES_REQUESTED'));
  });

  it('stays when the case ends in APPROVE', async () => {
    const id = await createCaseWithoutDiff(0);

    await court.orchestrator.run(id);

    await expect(outcome(id)).resolves.toStrictEqual(kept('RESOLVED_APPROVED'));
  });

  it('stays when the case cannot be reviewed and only a notice is posted', async () => {
    const id = await court.createCase();
    const unreviewable = new UnreviewableError('the diff is too large to review');
    court.git.diff.mockRejectedValue(unreviewable);

    await expect(court.orchestrator.run(id)).rejects.toBe(unreviewable);

    await expect(outcome(id)).resolves.toStrictEqual(kept('IN_PROGRESS'));
    expect(court.github.reviews.at(-1)?.body).toContain(noticeText(id, unreviewable.message));
  });

  it('stays, and the case still ends, when GitHub refuses the dismissal', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const id = await createCaseWithoutDiff(1);
    court.github.failMutation('FORBIDDEN');

    await court.orchestrator.run(id);

    expect(dismissals()).toStrictEqual([dismissalOf(id)]);
    expect(warn.mock.calls).toStrictEqual([[expect.stringContaining('review-old')]]);
    expect(court.github.reviews[0].state).toBe('CHANGES_REQUESTED');
    await expect(court.docket.load(id)).resolves.toMatchObject({
      status: 'RESOLVED_COMMENTED',
    });
    warn.mockRestore();
  });

  it('is dismissed by the next run, without a second review, after a retryable failure', async () => {
    const id = await createCaseWithoutDiff(1);
    court.github.failMutation();

    await expect(court.orchestrator.run(id)).rejects.toThrow(RetryableError);
    expect(court.github.reviews[0].state).toBe('CHANGES_REQUESTED');

    await court.orchestrator.run(id);

    expect(court.github.reviews.map(({ state }) => state)).toStrictEqual([
      'DISMISSED',
      'COMMENTED',
    ]);
    expect(dismissals()).toStrictEqual([dismissalOf(id), dismissalOf(id)]);
    await expect(court.docket.load(id)).resolves.toMatchObject({
      status: 'RESOLVED_COMMENTED',
    });
  });

  it('stays when the case is superseded while its review is posted', async () => {
    const id = await createCaseWithoutDiff(1);
    beforeEachPost(() =>
      court.prisma.case.update({ where: { id }, data: { status: 'SUPERSEDED' } })
    );

    await court.orchestrator.run(id);

    await expect(outcome(id)).resolves.toStrictEqual(kept('SUPERSEDED'));
  });
});
