import { Logger } from '@nestjs/common';
import { jest } from '@jest/globals';

import { RetryableError } from '#src/common/retryable-error.js';
import { UnreviewableError } from '#src/common/unreviewable-error.js';
import { noticeText } from '#src/verdict/comments.js';

import {
  beforeEachPost,
  claim,
  claimsAnswer,
  defense,
  evaluation,
  facts,
  fakeVerdict,
  verdict,
} from '../../test/helpers/fakeVerdict.js';

import type { CaseStatus } from '#generated/prisma/enums.js';

let court: Awaited<ReturnType<typeof fakeVerdict>>;

beforeEach(async () => {
  court = await fakeVerdict();
});

afterEach(async () => {
  await court.close();
});

const supersede = (id: number) =>
  court.prisma.case.update({ where: { id }, data: { status: 'SUPERSEDED' } });

const twoClaims = () => claimsAnswer(claim('First'), claim('Second', { startLine: 11 }));

describe('a case superseded', () => {
  /** Supersedes the case while the first post holding `text` is on its way. */
  const supersedeWhenPosting = (id: number, text: string) => {
    let postCount: number | undefined;
    beforeEachPost(async (_path, body) => {
      if (postCount === undefined && body.includes(text)) {
        // GitHub has not recorded this post yet.
        postCount = court.github.posts().length + 1;
        await supersede(id);
      }
    });

    return () => postCount;
  };

  const expectStopped = async (id: number, postCount: number | undefined) => {
    expect(court.github.posts()).toHaveLength(postCount!);
    await expect(court.docket.load(id)).resolves.toMatchObject({ status: 'SUPERSEDED' });
    expect(court.git.remove.mock.calls).toStrictEqual([[court.clonePath]]);
  };

  it('during a CLI call posts nothing more', async () => {
    const id = await court.createCase();
    let postCount: number | undefined;
    court.answers.push(
      twoClaims(),
      async () => {
        await supersede(id);
        postCount = court.github.posts().length;
        return defense(['C1', 'CONCEDED'], ['C2', 'CONCEDED']);
      },
      verdict('Done.')
    );

    await expect(court.orchestrator.run(id)).resolves.toBeUndefined();

    await expectStopped(id, postCount);
    expect(court.calls).toHaveLength(2);
  });

  it.each([
    ['threads', 'C1 (WARNING)', 1],
    ['replies', 'C1: CONCEDED', 2],
  ])('between two published %s posts nothing more', async (_name, text, callCount) => {
    const id = await court.createCase();
    const postCount = supersedeWhenPosting(id, text);
    court.answers.push(
      twoClaims(),
      defense(['C1', 'CONCEDED'], ['C2', 'CONCEDED']),
      verdict('Done.')
    );

    await expect(court.orchestrator.run(id)).resolves.toBeUndefined();

    await expectStopped(id, postCount());
    expect(court.calls).toHaveLength(callCount);
  });

  it('before the final review posts no review', async () => {
    court.config.max_turns = 3;
    const id = await court.createCase();
    const postCount = supersedeWhenPosting(id, 'C1: SUSTAINED');
    court.answers.push(
      claimsAnswer(claim('Only')),
      defense(['C1', 'DEFENDED']),
      evaluation(['C1', 'UPHELD']),
      verdict('It stands.', ['C1', 'SUSTAINED'])
    );

    await expect(court.orchestrator.run(id)).resolves.toBeUndefined();

    await expectStopped(id, postCount());
    expect(court.github.reviews).toStrictEqual([]);
  });
});

describe('a turn saved by another worker meanwhile', () => {
  it('resolves and leaves the other result', async () => {
    const id = await court.createCase();
    let saved: unknown;
    court.answers.push(
      async () => {
        const { file, startLine, title, objection, severity } = claim('Theirs');
        await court.docket.saveTurn(id, {
          turn: 1,
          role: 'PROSECUTOR',
          nextRole: 'ATTORNEY',
          payload: claimsAnswer(claim('Theirs')) as never,
          newClaims: [
            {
              code: 'C1',
              filePath: file,
              startLine,
              endLine: startLine,
              subjectType: 'line',
              severity,
              title,
              objection,
            },
          ],
        });
        saved = await court.docket.load(id);
        return twoClaims();
      },
      // Left over, so that a run that goes on has something to do.
      defense(['C1', 'CONCEDED'])
    );

    await expect(court.orchestrator.run(id)).resolves.toBeUndefined();

    expect(saved).toMatchObject({ currentTurn: 1, claims: [{ title: 'Theirs' }] });
    await expect(court.docket.load(id)).resolves.toStrictEqual(saved);
    expect(court.calls).toHaveLength(1);
    expect(court.github.posts()).toStrictEqual([]);
    expect(court.git.remove.mock.calls).toStrictEqual([[court.clonePath]]);
  });
});

describe('a case that is not run', () => {
  const inStatus = (status: CaseStatus) => () => court.createCase({ status });

  it.each([
    ['RESOLVED_APPROVED', inStatus('RESOLVED_APPROVED')],
    ['RESOLVED_CHANGES_REQUESTED', inStatus('RESOLVED_CHANGES_REQUESTED')],
    ['RESOLVED_COMMENTED', inStatus('RESOLVED_COMMENTED')],
    ['SUPERSEDED', inStatus('SUPERSEDED')],
    ['FAILED_PERMANENT', inStatus('FAILED_PERMANENT')],
    ['an unknown id', () => Promise.resolve(-1)],
  ])('%s is left alone', async (_name, arrange) => {
    const id = await arrange();
    const before = await court.docket.load(id);
    court.answers.push(claimsAnswer(), verdict('Done.'));

    await expect(court.orchestrator.run(id)).resolves.toBeUndefined();

    await expect(court.docket.load(id)).resolves.toStrictEqual(before);
    expect(court.calls).toStrictEqual([]);
    expect(court.github.requests).toStrictEqual([]);
    expect(court.git.checkout).not.toHaveBeenCalled();
  });
});

const unreviewable = new UnreviewableError('the diff is too large to review');

const reviewPosts = () => court.github.posts().filter(({ path }) => path.endsWith('/reviews'));

const notice = (id: number): unknown =>
  expect.stringContaining(noticeText(id, unreviewable.message));

describe('an UnreviewableError', () => {
  it('posts one notice with its message, then rejects with it', async () => {
    const id = await court.createCase();
    court.git.diff.mockRejectedValue(unreviewable);

    await expect(court.orchestrator.run(id)).rejects.toBe(unreviewable);
    await expect(court.orchestrator.run(id)).rejects.toBe(unreviewable);

    expect(court.github.reviews.map(({ body }) => body)).toStrictEqual([notice(id)]);
    expect(reviewPosts().map(({ body }) => body?.event)).toStrictEqual(['COMMENT']);
    await expect(court.docket.load(id)).resolves.toMatchObject({ status: 'IN_PROGRESS' });
    expect(court.git.remove).toHaveBeenCalledTimes(2);
  });

  it('keeps the status of a case that waits for the judge', async () => {
    const id = await court.createCase();
    court.git.diff.mockResolvedValueOnce({ text: '', facts, files: new Map() });
    court.answers.push(unreviewable);

    await expect(court.orchestrator.run(id)).rejects.toBe(unreviewable);

    expect(court.github.reviews.map(({ body }) => body)).toStrictEqual([notice(id)]);
    await expect(court.docket.load(id)).resolves.toMatchObject({ status: 'AWAITING_JUDGE' });
  });
});

describe('any other permanent error', () => {
  it('posts nothing and rejects', async () => {
    const id = await court.createCase();
    const failure = new Error('fatal: not a git repository: /tmp/merge-verdict/1');
    court.git.diff.mockRejectedValue(failure);

    await expect(court.orchestrator.run(id)).rejects.toBe(failure);

    expect(court.github.posts()).toStrictEqual([]);
    expect(court.git.remove.mock.calls).toStrictEqual([[court.clonePath]]);
  });
});

describe('a notice that hits a rate limit', () => {
  it('rejects with the RetryableError, with the original error logged', async () => {
    const id = await court.createCase();
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    court.git.diff.mockRejectedValue(unreviewable);
    court.github.refuse(429);

    await expect(court.orchestrator.run(id)).rejects.toThrow(RetryableError);

    expect(log.mock.calls).toStrictEqual([
      [expect.stringContaining(unreviewable.message), unreviewable.stack],
    ]);
    expect(court.github.reviews).toStrictEqual([]);
    expect(court.git.remove.mock.calls).toStrictEqual([[court.clonePath]]);
    log.mockRestore();
  });
});

describe('a second run after a notice', () => {
  it('posts the real review', async () => {
    const id = await court.createCase();
    court.git.diff.mockRejectedValueOnce(unreviewable);
    court.answers.push(claimsAnswer(), verdict('Fine now.'));
    await expect(court.orchestrator.run(id)).rejects.toBe(unreviewable);

    await court.orchestrator.run(id);

    expect(court.github.reviews.map(({ body }) => body)).toStrictEqual([
      notice(id),
      expect.stringContaining('Fine now.'),
    ]);
    await expect(court.docket.load(id)).resolves.toMatchObject({ status: 'RESOLVED_APPROVED' });
  });
});

describe('a case superseded before the notice', () => {
  it('posts nothing and resolves', async () => {
    const id = await court.createCase();
    court.git.diff.mockImplementation(async () => {
      await supersede(id);
      throw unreviewable;
    });

    await expect(court.orchestrator.run(id)).resolves.toBeUndefined();

    expect(court.github.posts()).toStrictEqual([]);
    await expect(court.docket.load(id)).resolves.toMatchObject({ status: 'SUPERSEDED' });
    expect(court.git.remove.mock.calls).toStrictEqual([[court.clonePath]]);
  });
});

describe('a case gone before the notice', () => {
  it('posts nothing and warns that it is unknown', async () => {
    const id = await court.createCase();
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    court.git.diff.mockImplementation(async () => {
      await court.prisma.case.delete({ where: { id } });
      throw unreviewable;
    });

    await expect(court.orchestrator.run(id)).resolves.toBeUndefined();

    expect(court.github.posts()).toStrictEqual([]);
    expect(warn.mock.calls).toStrictEqual([[`case ${id} is unknown`]]);
    expect(error.mock.calls).toStrictEqual([
      [expect.stringContaining(unreviewable.message), unreviewable.stack],
    ]);
    warn.mockRestore();
    error.mockRestore();
  });
});
