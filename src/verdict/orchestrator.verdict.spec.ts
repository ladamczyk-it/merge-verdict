import { jest } from '@jest/globals';

import { RetryableError } from '#src/common/retryable-error.js';
import { parseDiff } from '#src/git/diff-lines.js';

import {
  claim,
  claimsAnswer,
  defense,
  diffText,
  evaluation,
  facts,
  fakeVerdict,
  mutatedThreads,
  verdict,
  whenPosting,
} from '../../test/helpers/fakeVerdict.js';

import type { VerdictConfig } from '#src/config/verdict-config.dto.js';

let court: Awaited<ReturnType<typeof fakeVerdict>>;

beforeEach(async () => {
  court = await fakeVerdict();
});

afterEach(async () => {
  await court.close();
});

const tasks = () => court.calls.map(({ task }) => task);

const reviewEvents = () =>
  court.github
    .posts()
    .filter(({ path }) => path.endsWith('/reviews'))
    .map(({ body }) => body?.event);

const reviewBodies = () => court.github.reviews.map(({ body }) => body);

describe('full consensus', () => {
  it('asks the judge to rule on nothing and posts one review', async () => {
    const id = await court.createCase();
    court.answers.push(
      claimsAnswer(claim('Only', { severity: 'BLOCKER' })),
      defense(['C1', 'CONCEDED']),
      verdict('All good.')
    );

    await court.orchestrator.run(id);

    expect(tasks()).toStrictEqual(['claims', 'defense', 'verdict']);
    expect(court.calls[2].prompt).toContain('Rule on these claims: none\n');
    expect(reviewEvents()).toStrictEqual(['REQUEST_CHANGES']);
    expect(reviewBodies()).toStrictEqual([expect.stringContaining('Decided by consensus')]);
    expect(reviewBodies()[0]).toContain('All good.');
    await expect(court.docket.load(id)).resolves.toMatchObject({
      status: 'RESOLVED_CHANGES_REQUESTED',
      verdictSource: 'CONSENSUS',
      currentTurn: 3,
      githubReviewId: BigInt(court.github.reviews[0].fullDatabaseId),
      events: [{ turn: 1 }, { turn: 2 }, { role: 'JUDGE', payload: { event: 'REQUEST_CHANGES' } }],
    });
  });
});

describe('a deadlock', () => {
  it('resolves the overruled thread and links the sustained one that stays open', async () => {
    court.config.max_turns = 3;
    const id = await court.createCase();
    court.answers.push(
      claimsAnswer(claim('Blocking', { severity: 'BLOCKER' }), claim('Minor', { startLine: 11 })),
      defense(['C1', 'DEFENDED'], ['C2', 'DEFENDED']),
      evaluation(['C1', 'UPHELD'], ['C2', 'UPHELD']),
      verdict('One stands.', ['C1', 'OVERRULED'], ['C2', 'SUSTAINED'])
    );

    await court.orchestrator.run(id);

    const [overruled, sustained] = court.github.threads;
    expect(mutatedThreads(court.github)).toStrictEqual([overruled.id]);
    expect(overruled.comments.at(-1)?.body).toContain('C1: OVERRULED');
    expect(sustained.comments.at(-1)?.body).toContain('C2: SUSTAINED');
    expect(court.github.threads.map(({ comments }) => comments.length)).toStrictEqual([4, 4]);
    expect(reviewEvents()).toStrictEqual(['APPROVE']);
    expect(reviewBodies()[0]).toContain("Decided by the judge's ruling");
    expect(reviewBodies()[0]).toContain(
      `Still open: 1 ([C2 WARNING](https://github.com/acme/shop/pull/7#discussion_r${sustained.comments[0].fullDatabaseId}))`
    );
    await expect(court.docket.load(id)).resolves.toMatchObject({
      status: 'RESOLVED_APPROVED',
      verdictSource: 'JUDGE_RULING',
      claims: [
        { status: 'OVERRULED', isThreadResolved: true, judgeRationale: 'C1: OVERRULED.' },
        { status: 'SUSTAINED', isThreadResolved: false, judgeRationale: 'C2: SUSTAINED.' },
      ],
    });
  });
});

describe('no claims', () => {
  it('runs the prosecutor and the judge only, and approves', async () => {
    const id = await court.createCase();
    court.answers.push(claimsAnswer(), verdict('Nothing to object to.'));

    await court.orchestrator.run(id);

    expect(tasks()).toStrictEqual(['claims', 'verdict']);
    expect(reviewEvents()).toStrictEqual(['APPROVE']);
    await expect(court.docket.load(id)).resolves.toMatchObject({ status: 'RESOLVED_APPROVED' });
  });
});

describe('an empty diff text', () => {
  const coverage = { full: 0, partial: 0, too_large: 0, binary: 0, ignored: 1 };
  const showNoText = () =>
    court.git.diff.mockResolvedValueOnce({
      text: '',
      facts: { ...facts, files: [facts.files[1]], coverage },
      files: new Map(),
    });

  it('runs only the judge and reviews with a comment', async () => {
    const id = await court.createCase();
    showNoText();
    court.answers.push(verdict('Nothing to read.'));

    await court.orchestrator.run(id);

    expect(tasks()).toStrictEqual(['verdict']);
    expect(reviewEvents()).toStrictEqual(['COMMENT']);
    expect(reviewBodies()[0]).toContain('Ignored files: `a.lock`');
    await expect(court.docket.load(id)).resolves.toMatchObject({
      status: 'RESOLVED_COMMENTED',
      events: [{ turn: 1, role: 'JUDGE', payload: { event: 'COMMENT', scope: { coverage } } }],
    });
  });

  const failTheJudge = async () => {
    const id = await court.createCase();
    showNoText();
    court.answers.push(new Error('the judge is down'));
    await expect(court.orchestrator.run(id)).rejects.toThrow('the judge is down');

    return id;
  };

  it('asks the prosecutor first once the diff has text', async () => {
    const id = await failTheJudge();
    court.answers.push(
      claimsAnswer(claim('Blocking', { severity: 'BLOCKER' })),
      defense(['C1', 'CONCEDED']),
      verdict('It stands.')
    );

    await court.orchestrator.run(id);

    expect(tasks()).toStrictEqual(['verdict', 'claims', 'defense', 'verdict']);
    expect(reviewEvents()).toStrictEqual(['REQUEST_CHANGES']);
  });

  it('asks only the judge again while the diff has no text', async () => {
    const id = await failTheJudge();
    showNoText();
    court.answers.push(verdict('Nothing to read.'));

    await court.orchestrator.run(id);

    expect(tasks()).toStrictEqual(['verdict', 'verdict']);
    expect(reviewEvents()).toStrictEqual(['COMMENT']);
  });
});

describe('a ruling the judge was not asked for', () => {
  it.each([
    ['on an agreed claim', 'C1'],
    ['on an unknown code', 'C9'],
  ])('%s rejects and saves nothing', async (_name, code) => {
    court.config.max_turns = 3;
    const id = await court.createCase();
    let before: unknown;
    let postCount: number | undefined;
    court.answers.push(
      claimsAnswer(claim('Agreed'), claim('Deadlocked', { startLine: 11 })),
      defense(['C1', 'CONCEDED'], ['C2', 'DEFENDED']),
      evaluation(['C2', 'UPHELD']),
      async () => {
        before = await court.docket.load(id);
        postCount = court.github.posts().length;
        return verdict('Ruled.', ['C2', 'SUSTAINED'], [code, 'OVERRULED']);
      }
    );

    await expect(court.orchestrator.run(id)).rejects.toThrow(RetryableError);

    expect(before).toMatchObject({ currentTurn: 3 });
    await expect(court.docket.load(id)).resolves.toStrictEqual(before);
    expect(court.github.posts()).toHaveLength(postCount!);
  });
});

const partlyShown = {
  full: 1,
  partial: 1,
  too_large: 0,
  binary: 0,
  ignored: 1,
};

const showPartly = () =>
  court.git.diff.mockResolvedValueOnce({
    text: diffText,
    facts: { ...facts, coverage: partlyShown },
    files: parseDiff(diffText),
  });

describe('a partial file with no blocking claim', () => {
  it('gives a comment although the judge writes "Approved"', async () => {
    const id = await court.createCase();
    showPartly();
    court.answers.push(
      claimsAnswer(claim('Minor')),
      defense(['C1', 'CONCEDED']),
      verdict('Approved')
    );

    await court.orchestrator.run(id);

    expect(reviewEvents()).toStrictEqual(['COMMENT']);
    expect(reviewBodies()[0]).toContain('Reviewed by Merge Verdict without approval');
    await expect(court.docket.load(id)).resolves.toMatchObject({ status: 'RESOLVED_COMMENTED' });
  });
});

describe('a second run after a failure', () => {
  const debate = () => {
    court.config.max_turns = 3;
    court.answers.push(
      claimsAnswer(claim('Blocking', { severity: 'BLOCKER' })),
      defense(['C1', 'DEFENDED']),
      evaluation(['C1', 'UPHELD']),
      verdict('It stands.', ['C1', 'SUSTAINED'])
    );
  };

  it.each([
    [
      "after the judge's turn",
      () => whenPosting('C1: SUSTAINED', () => court.github.refuse(502)),
      'post reply failed with status 502',
    ],
    [
      'between the review and its saving',
      () =>
        jest
          .spyOn(court.docket, 'closeCase')
          .mockRejectedValueOnce(new Error('the database is locked')),
      'the database is locked',
    ],
  ])('%s posts one review without a checkout or a CLI call', async (_name, fail, message) => {
    const id = await court.createCase();
    debate();
    fail();
    await expect(court.orchestrator.run(id)).rejects.toThrow(message);

    await court.orchestrator.run(id);

    expect(court.github.reviews).toHaveLength(1);
    expect(court.github.threads.map(({ comments }) => comments.length)).toStrictEqual([4]);
    expect(court.git.checkout).toHaveBeenCalledTimes(1);
    expect(tasks()).toStrictEqual(['claims', 'defense', 'evaluation', 'verdict']);
    await expect(court.docket.load(id)).resolves.toMatchObject({
      status: 'RESOLVED_CHANGES_REQUESTED',
      githubReviewId: BigInt(court.github.reviews[0].fullDatabaseId),
    });
  });
});

describe('a max_diff_bytes raised before the second run', () => {
  it("doesn't change the verdict", async () => {
    const id = await court.createCase();
    court.config.diff = { max_diff_bytes: 1000 } as VerdictConfig['diff'];
    showPartly();
    court.answers.push(claimsAnswer(), verdict('Nothing found.'));
    whenPosting('Summary by the judge', () => court.github.refuse(502));
    await expect(court.orchestrator.run(id)).rejects.toThrow('post review failed with status 502');
    // The stub's diff is whole again, as a higher limit would make it.
    court.config.diff.max_diff_bytes = 1_000_000;

    await court.orchestrator.run(id);

    expect(reviewEvents()).toStrictEqual(['COMMENT', 'COMMENT']);
    expect(court.github.reviews).toHaveLength(1);
    await expect(court.docket.load(id)).resolves.toMatchObject({ status: 'RESOLVED_COMMENTED' });
  });
});
