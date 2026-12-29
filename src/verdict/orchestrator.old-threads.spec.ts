import { RetryableError } from '#src/common/retryable-error.js';

import {
  addEarlierCase,
  answerOld,
  beforeEachPost,
  claimsAnswer,
  defense,
  evaluation,
  fakeVerdict,
  verdict,
  type EarlierClaim,
} from '../../test/helpers/fakeVerdict.js';

import type { CaseStatus } from '#generated/prisma/enums.js';

let court: Awaited<ReturnType<typeof fakeVerdict>>;

beforeEach(async () => {
  court = await fakeVerdict();
});

afterEach(async () => {
  await court.close();
});

const earlierCase = (status: CaseStatus, ...claims: EarlierClaim[]) =>
  addEarlierCase(court, status, ...claims);

/** A finished case with one conceded claim, then a new case to run. */
const followUpCase = async (fields?: { isCourtThread: boolean }) => {
  await earlierCase('RESOLVED_CHANGES_REQUESTED', ['C1', 'CONCEDED', 'WARNING', fields]);

  return court.createCase();
};

/** Each resolve and reopen GitHub got, as `<mutation> <thread>`, in order. */
const mutations = () =>
  court.github.requests.flatMap(({ body }) => {
    const { query, variables } = (body ?? {}) as {
      query?: string;
      variables?: { threadId?: string };
    };
    const name = /^mutation\b[^{]*\{\s*(\w+)/.exec(query ?? '')?.[1];

    return name ? [`${name} ${variables?.threadId}`] : [];
  });

const bodiesIn = (threadId: string) =>
  court.github.threads.find(({ id }) => id === threadId)?.comments.map(({ body }) => body);

const threadIds = () => court.github.threads.map(({ id }) => id);

const savedClaim = async (id: number) => (await court.docket.load(id))?.claims[0];

const holding = (text: string): unknown => expect.stringContaining(text);

/** The prosecutor's reply to the old claim C1 in case `id`. */
const followUpReply = (id: number, words: string, status: string) =>
  holding(`**C1: ${words}** (Case ${id})\n\nC1: ${status}.`);

describe('turn 1 in the old threads', () => {
  it('replies to a FIXED claim, opens no thread and resolves the old one', async () => {
    const id = await followUpCase();
    court.answers.push(answerOld([['C1', 'FIXED']]), verdict('Fixed.'));

    await court.orchestrator.run(id);

    expect(threadIds()).toStrictEqual(['old-C1']);
    expect(bodiesIn('old-C1')).toStrictEqual(['C1', followUpReply(id, 'FIXED', 'FIXED')]);
    expect(mutations()).toStrictEqual(['resolveReviewThread old-C1']);
    await expect(savedClaim(id)).resolves.toMatchObject({ isThreadResolved: true });
  });

  it.each([
    ['NOT_FIXED', 'NOT FIXED'],
    ['CANT_TELL', "CAN'T TELL"],
  ])('reopens the thread of a %s claim, where the attorney answers', async (status, words) => {
    const id = await followUpCase();
    court.answers.push(
      answerOld([['C1', status]]),
      defense(['C1', 'CONCEDED']),
      verdict('Still there.')
    );

    await court.orchestrator.run(id);

    expect(threadIds()).toStrictEqual(['old-C1']);
    expect(bodiesIn('old-C1')).toStrictEqual([
      'C1',
      followUpReply(id, words, status),
      holding('**C1: CONCEDED**'),
    ]);
    expect(mutations()).toStrictEqual(['unresolveReviewThread old-C1']);
  });

  it('resolves the thread of a DUPLICATE claim, links the older one and leaves it open', async () => {
    await earlierCase('RESOLVED_CHANGES_REQUESTED', ['C1', 'CONCEDED'], ['C2', 'CONCEDED']);
    const id = await court.createCase();
    court.answers.push(
      {
        followUps: [
          { code: 'C1', status: 'NOT_FIXED', reason: 'Still there.' },
          { code: 'C2', status: 'DUPLICATE', duplicateOf: 'C1', reason: 'Same fault.' },
        ],
        ...claimsAnswer(),
      },
      defense(['C1', 'CONCEDED']),
      verdict('One fault.')
    );

    await court.orchestrator.run(id);

    expect(mutations()).toStrictEqual([
      'unresolveReviewThread old-C1',
      'resolveReviewThread old-C2',
    ]);
    expect(bodiesIn('old-C2')?.[1]).toContain(
      '[C1](https://github.com/acme/shop/pull/7#discussion_r1)'
    );
  });

  it('posts no second reply and resolves the thread after a failed resolve', async () => {
    const id = await followUpCase();
    court.answers.push(answerOld([['C1', 'FIXED']]), verdict('Fixed.'));
    court.github.failMutation();
    await expect(court.orchestrator.run(id)).rejects.toThrow(RetryableError);
    await expect(savedClaim(id)).resolves.toMatchObject({ isThreadResolved: false });

    await court.orchestrator.run(id);

    expect(bodiesIn('old-C1')).toHaveLength(2);
    expect(mutations()).toStrictEqual(['resolveReviewThread old-C1', 'resolveReviewThread old-C1']);
    await expect(savedClaim(id)).resolves.toMatchObject({ isThreadResolved: true });
  });

  it('reaches a verdict when GitHub refuses the resolve', async () => {
    const id = await followUpCase();
    court.answers.push(answerOld([['C1', 'FIXED']]), verdict('Fixed.'));
    court.github.failMutation('FORBIDDEN');

    await court.orchestrator.run(id);

    expect(mutations()).toStrictEqual(['resolveReviewThread old-C1']);
    await expect(court.docket.load(id)).resolves.toMatchObject({
      status: 'RESOLVED_APPROVED',
      claims: [{ isThreadResolved: false }],
    });
  });

  it.each([
    ['FIXED', 'FIXED', []],
    ['NOT_FIXED', 'NOT FIXED', [defense(['C1', 'CONCEDED'])]],
  ])(
    "replies to a %s claim in somebody else's thread without changing it",
    async (status, words, later) => {
      const id = await followUpCase({ isCourtThread: false });
      court.answers.push(answerOld([['C1', status]]), ...later, verdict('Done.'));

      await court.orchestrator.run(id);

      expect(bodiesIn('old-C1')?.[1]).toStrictEqual(followUpReply(id, words, status));
      expect(mutations()).toStrictEqual([]);
    }
  );

  it("leaves somebody else's thread when the claim is dropped in a later turn", async () => {
    const id = await followUpCase({ isCourtThread: false });
    court.answers.push(
      answerOld([['C1', 'NOT_FIXED']]),
      defense(['C1', 'DEFENDED']),
      evaluation(['C1', 'DISMISSED']),
      verdict('Withdrawn.')
    );

    await court.orchestrator.run(id);

    expect(bodiesIn('old-C1')?.at(-1)).toContain('**C1: DISMISSED**');
    expect(mutations()).toStrictEqual([]);
  });

  it('gives the second claim no reply when the case is superseded at the first', async () => {
    await earlierCase('RESOLVED_CHANGES_REQUESTED', ['C1', 'CONCEDED'], ['C2', 'CONCEDED']);
    const id = await court.createCase();
    // The first post of the run is the reply to C1.
    beforeEachPost(() =>
      court.prisma.case.update({ where: { id }, data: { status: 'SUPERSEDED' } })
    );
    court.answers.push(
      answerOld([
        ['C1', 'FIXED'],
        ['C2', 'FIXED'],
      ])
    );

    await court.orchestrator.run(id);

    expect(bodiesIn('old-C1')).toHaveLength(2);
    expect(bodiesIn('old-C2')).toStrictEqual(['C2']);
  });
});

describe('the threads of a cut-off case', () => {
  it('resolves and saves the thread of a DISMISSED claim before the CLI starts', async () => {
    const earlierId = await earlierCase('SUPERSEDED', ['C1', 'DISMISSED']);
    const id = await court.createCase();
    let beforeCli: string[] = [];
    court.answers.push(() => {
      beforeCli = mutations();
      return Promise.resolve(claimsAnswer());
    }, verdict('Nothing new.'));

    await court.orchestrator.run(id);

    expect(beforeCli).toStrictEqual(['resolveReviewThread old-C1']);
    expect(mutations()).toStrictEqual(beforeCli);
    await expect(savedClaim(earlierId)).resolves.toMatchObject({ isThreadResolved: true });
  });

  it('leaves the thread of an OPEN claim alone until the answer is saved', async () => {
    await earlierCase('SUPERSEDED', ['C1', 'OPEN']);
    const id = await court.createCase();
    // It answers no old claim, so the run fails between the CLI and the save.
    court.answers.push(claimsAnswer());

    await expect(court.orchestrator.run(id)).rejects.toThrow(RetryableError);

    expect(court.calls).toHaveLength(1);
    expect(mutations()).toStrictEqual([]);
  });
});
