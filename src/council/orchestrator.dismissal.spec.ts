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
  fakeCouncil,
  verdict,
} from '../../test/helpers/fakeCouncil.js';

import type { CaseStatus } from '#generated/prisma/enums.js';

let council: Awaited<ReturnType<typeof fakeCouncil>>;

beforeEach(async () => {
  council = await fakeCouncil();
  council.github.reviews.push({
    id: 'review-old',
    state: 'CHANGES_REQUESTED',
    viewerDidAuthor: true,
    fullDatabaseId: '1',
    body: 'The old block',
  });
});

afterEach(async () => {
  await council.close();
});

/** A case with no changed text, so only the judge runs; a file too large to read bars approval. */
const createCaseWithoutDiff = async (tooLarge: number) => {
  council.git.diff.mockResolvedValue({
    text: '',
    facts: { ...facts, coverage: { ...facts.coverage, too_large: tooLarge } },
    files: new Map(),
  });
  council.answers.push(verdict('Nothing found.'));

  return council.createCase();
};

/** The variables of each dismissal GitHub got. */
const dismissals = () =>
  council.github.requests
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
  oldReview: council.github.reviews[0].state,
  status: (await council.docket.load(caseId))?.status,
});

const kept = (status: CaseStatus) => ({
  dismissals: [],
  oldReview: 'CHANGES_REQUESTED',
  status,
});

describe("the council's old blocking review", () => {
  it('is dismissed when the case ends in COMMENT', async () => {
    const id = await createCaseWithoutDiff(1);

    await council.orchestrator.run(id);

    expect(dismissals()).toStrictEqual([dismissalOf(id)]);
    expect(council.github.reviews.map(({ state }) => state)).toStrictEqual([
      'DISMISSED',
      'COMMENTED',
    ]);
  });

  it('stays when the case ends in REQUEST_CHANGES', async () => {
    const id = await council.createCase();
    council.answers.push(
      claimsAnswer(claim('Only', { severity: 'BLOCKER' })),
      defense(['C1', 'CONCEDED']),
      verdict('It stands.')
    );

    await council.orchestrator.run(id);

    await expect(outcome(id)).resolves.toStrictEqual(kept('RESOLVED_CHANGES_REQUESTED'));
  });

  it('stays when the case ends in APPROVE', async () => {
    const id = await createCaseWithoutDiff(0);

    await council.orchestrator.run(id);

    await expect(outcome(id)).resolves.toStrictEqual(kept('RESOLVED_APPROVED'));
  });

  it('stays when the case cannot be reviewed and only a notice is posted', async () => {
    const id = await council.createCase();
    const unreviewable = new UnreviewableError('the diff is too large to review');
    council.git.diff.mockRejectedValue(unreviewable);

    await expect(council.orchestrator.run(id)).rejects.toBe(unreviewable);

    await expect(outcome(id)).resolves.toStrictEqual(kept('IN_PROGRESS'));
    expect(council.github.reviews.at(-1)?.body).toContain(noticeText(id, unreviewable.message));
  });

  it('stays, and the case still ends, when GitHub refuses the dismissal', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const id = await createCaseWithoutDiff(1);
    council.github.failMutation('FORBIDDEN');

    await council.orchestrator.run(id);

    expect(dismissals()).toStrictEqual([dismissalOf(id)]);
    expect(warn.mock.calls).toStrictEqual([[expect.stringContaining('review-old')]]);
    expect(council.github.reviews[0].state).toBe('CHANGES_REQUESTED');
    await expect(council.docket.load(id)).resolves.toMatchObject({
      status: 'RESOLVED_COMMENTED',
    });
    warn.mockRestore();
  });

  it('is dismissed by the next run, without a second review, after a retryable failure', async () => {
    const id = await createCaseWithoutDiff(1);
    council.github.failMutation();

    await expect(council.orchestrator.run(id)).rejects.toThrow(RetryableError);
    expect(council.github.reviews[0].state).toBe('CHANGES_REQUESTED');

    await council.orchestrator.run(id);

    expect(council.github.reviews.map(({ state }) => state)).toStrictEqual([
      'DISMISSED',
      'COMMENTED',
    ]);
    expect(dismissals()).toStrictEqual([dismissalOf(id), dismissalOf(id)]);
    await expect(council.docket.load(id)).resolves.toMatchObject({
      status: 'RESOLVED_COMMENTED',
    });
  });

  it('stays when the case is superseded while its review is posted', async () => {
    const id = await createCaseWithoutDiff(1);
    beforeEachPost(() =>
      council.prisma.case.update({ where: { id }, data: { status: 'SUPERSEDED' } })
    );

    await council.orchestrator.run(id);

    await expect(outcome(id)).resolves.toStrictEqual(kept('SUPERSEDED'));
  });
});
