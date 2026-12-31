import { jest } from '@jest/globals';
import { Logger } from '@nestjs/common';

import { RetryableError } from '#src/common/retryable-error.js';
import { createOctokit } from '#src/github/create-octokit.js';
import { GitHubError } from '#src/github/github-error.js';
import { GitHubService } from '#src/github/github.service.js';

import { StenographerService } from './stenographer.service.js';

import { appEnv, reviewCase, fakeGitHub, refusal } from '../../test/helpers/fakeGitHub.js';
import { stderr } from '../../test/helpers/stableStderr.js';

let github: ReturnType<typeof fakeGitHub>;
let stenographer: StenographerService;

beforeEach(() => {
  github = fakeGitHub();
  stenographer = new StenographerService(new GitHubService(createOctokit(appEnv)));
});

afterEach(() => {
  github.restore();
});

const read = () => stenographer.read(reviewCase);

const comment = (id: string, login = 'octocat', type = 'User') => ({
  fullDatabaseId: id,
  body: `Comment ${id}`,
  viewerDidAuthor: false,
  author: { __typename: type, login },
  createdAt: '2026-12-01T10:00:00Z',
  updatedAt: '2026-12-02T10:00:00Z',
  isMinimized: false,
});
const threadComment = (id: string, login?: string, type?: string) => ({
  ...comment(id, login, type),
  originalCommit: { oid: 'b'.repeat(40) },
});
const review = (id: string, login?: string, type?: string) => ({
  ...comment(id, login, type),
  state: 'APPROVED' as const,
  commit: { oid: 'c'.repeat(40) },
});
const thread = (comments: ReturnType<typeof threadComment>[]) => ({
  id: 'T1',
  isResolved: false,
  resolvedBy: null,
  isOutdated: false,
  path: 'src/a.ts',
  subjectType: 'LINE' as const,
  diffSide: 'RIGHT' as const,
  startDiffSide: null,
  line: 12,
  startLine: 10,
  originalLine: 8,
  originalStartLine: 6,
  comments,
});

const record = (id: string, login = 'octocat', isBot = false) => ({
  id: BigInt(id),
  author: { login, isBot },
  createdAt: '2026-12-01T10:00:00Z',
  updatedAt: '2026-12-02T10:00:00Z',
  text: `Comment ${id}`,
});

describe('the records', () => {
  it('returns a thread comment, a main-thread comment and a review from a person and a bot', async () => {
    github.threads.push(thread([threadComment('1'), threadComment('2', 'linter', 'Bot')]));
    github.mainThread.push(comment('3'), comment('4', 'linter', 'Bot'));
    github.reviews.push(review('5'), review('6', 'linter', 'Bot'));
    const commit = 'c'.repeat(40);

    await expect(read()).resolves.toStrictEqual({
      threads: [
        {
          threadId: 'T1',
          rootCommentId: 1n,
          isStartedByCourt: false,
          isResolved: false,
          resolvedBy: null,
          isOutdated: false,
          path: 'src/a.ts',
          subjectType: 'LINE',
          side: 'RIGHT',
          lines: { startLine: 10, endLine: 12 },
          originalLines: { startLine: 6, endLine: 8 },
          originalCommit: 'b'.repeat(40),
          records: [
            { ...record('1'), suggestions: [] },
            { ...record('2', 'linter', true), suggestions: [] },
          ],
        },
      ],
      mainThread: [record('3'), record('4', 'linter', true)],
      reviews: [
        { ...record('5'), state: 'APPROVED', commit },
        { ...record('6', 'linter', true), state: 'APPROVED', commit },
      ],
    });
  });
});

describe('the text of a record', () => {
  it('is cleaned and cut at 10,000 characters', async () => {
    github.mainThread.push({
      ...comment('1'),
      body: `<!-- hidden -->a\u200B${'b'.repeat(10_000)}`,
    });

    const { mainThread } = await read();

    expect(mainThread[0].text).toBe(
      `a[1 invisible characters]${'b'.repeat(9975)}[cut after 10000 characters]`
    );
  });
});

describe('comments that do not count', () => {
  it.each([
    ['a user with read permission', comment('1', 'reader')],
    ['a deleted account', { ...comment('1'), author: null }],
    ['a Mannequin', comment('1', 'ghost', 'Mannequin')],
    ['a hidden comment by a writer', { ...comment('1'), isMinimized: true }],
  ])('gives no record for %s', async (_case, left) => {
    github.permissions.reader = 'read';
    github.mainThread.push(left);

    await expect(read()).resolves.toMatchObject({ mainThread: [] });
  });
});

describe('who is asked for', () => {
  it('gives no record for a user with read permission whose login ends in -bot', async () => {
    github.permissions['helper-bot'] = 'read';
    github.mainThread.push(comment('1', 'helper-bot'));

    await expect(read()).resolves.toMatchObject({ mainThread: [] });
  });

  it('takes a bot without asking for its permission', async () => {
    github.mainThread.push(comment('1', 'linter', 'Bot'));

    const { mainThread } = await read();

    expect(mainThread).toStrictEqual([record('1', 'linter', true)]);
    expect(github.posts()).toStrictEqual([]);
  });

  it('asks nothing for a hidden comment or a Mannequin', async () => {
    github.mainThread.push({ ...comment('1'), isMinimized: true });
    github.mainThread.push(comment('2', 'ghost', 'Mannequin'));

    await read();

    expect(github.posts()).toStrictEqual([]);
  });

  it('asks once for one user across a thread, the main thread and a review', async () => {
    github.threads.push(thread([threadComment('1')]));
    github.mainThread.push(comment('2'));
    github.reviews.push(review('3'));

    await read();

    expect(github.posts().map(({ path }) => path)).toStrictEqual([
      '/repos/acme/shop/collaborators/octocat/permission',
    ]);
  });
});

describe('a failed permission request', () => {
  let printed: jest.Spied<typeof stderr.write>;
  const requestFailed = (status: string) => [
    [`GET /repos/acme/shop/collaborators/octocat/permission - ${status} with id UNKNOWN in #ms`],
  ];

  beforeEach(() => {
    // Octokit binds console.error when it is first imported; stableStderr's seam is behind it.
    printed = jest.spyOn(stderr, 'write').mockImplementation(() => undefined);
  });

  afterEach(() => {
    printed.mockRestore();
  });

  it('leaves out only that author after a 404', async () => {
    github.mainThread.push(comment('1'), comment('2', 'hubot'));
    github.permissionAnswers.push(refusal(404));

    const { mainThread } = await read();

    expect(mainThread).toStrictEqual([record('2', 'hubot')]);
    expect(printed.mock.calls).toStrictEqual(requestFailed('four-zero-four'));
  });

  it("rejects with the 'refused' error after a 403", async () => {
    github.mainThread.push(comment('1'));
    github.permissionAnswers.push(refusal(403));

    const reading = read();

    await expect(reading).rejects.toThrow(GitHubError);
    await expect(reading).rejects.toMatchObject({ reason: 'refused' });
    expect(printed.mock.calls).toStrictEqual(requestFailed('four-zero-three'));
  });

  it('rejects with RetryableError after a 500', async () => {
    github.mainThread.push(comment('1'));
    github.permissionAnswers.push(refusal(500));

    await expect(read()).rejects.toThrow(RetryableError);
    expect(printed.mock.calls).toStrictEqual(requestFailed('five-zero-zero'));
  });
});

describe('a thread of the court', () => {
  const own = { ...threadComment('1'), viewerDidAuthor: true };

  it('comes back with its root and only the answer', async () => {
    github.threads.push({
      ...thread([own, threadComment('2')]),
      isResolved: true,
      resolvedBy: { login: 'octocat' },
    });

    const { threads } = await read();

    expect(threads).toMatchObject([
      { isStartedByCourt: true, resolvedBy: 'octocat', rootCommentId: 1n },
    ]);
    expect(threads[0].records).toStrictEqual([{ ...record('2'), suggestions: [] }]);
  });
});

describe('which threads come back', () => {
  const own = { ...threadComment('1'), viewerDidAuthor: true };

  it('keeps a thread of the court with no answer', async () => {
    github.threads.push(thread([own]));

    const { threads } = await read();

    expect(threads).toMatchObject([{ threadId: 'T1', records: [] }]);
  });

  it('drops a thread whose only comment was left out', async () => {
    github.permissions.reader = 'read';
    github.threads.push(thread([threadComment('1', 'reader')]));

    await expect(read()).resolves.toMatchObject({ threads: [] });
  });

  it('keeps only the answer to a stranger who started a thread', async () => {
    github.permissions.reader = 'read';
    github.threads.push(thread([threadComment('1', 'reader'), threadComment('2')]));

    const { threads } = await read();

    expect(threads).toMatchObject([{ rootCommentId: 1n, isStartedByCourt: false }]);
    expect(threads[0].records).toStrictEqual([{ ...record('2'), suggestions: [] }]);
  });
});

describe('the main thread and reviews', () => {
  let logged: jest.Spied<typeof Logger.prototype.log>;

  beforeEach(() => {
    logged = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    logged.mockRestore();
  });

  it("neither returns nor counts the court's own", async () => {
    github.mainThread.push({ ...comment('1'), viewerDidAuthor: true });
    github.reviews.push({ ...review('2'), viewerDidAuthor: true });

    await expect(read()).resolves.toMatchObject({ mainThread: [], reviews: [] });
    expect(logged).not.toHaveBeenCalled();
  });

  it('skips a review with a blank body without counting it or asking', async () => {
    github.reviews.push({ ...review('1'), body: ' \n' });

    await expect(read()).resolves.toMatchObject({ reviews: [] });
    expect(github.posts()).toStrictEqual([]);
    expect(logged).not.toHaveBeenCalled();
  });

  it('keeps a dismissed review with text', async () => {
    github.reviews.push({ ...review('1'), state: 'DISMISSED' });

    const { reviews } = await read();

    expect(reviews).toStrictEqual([{ ...record('1'), state: 'DISMISSED', commit: 'c'.repeat(40) }]);
  });
});

describe('where a thread is, and its suggestions', () => {
  const body = 'Use this:\n```suggestion\n  const a = 1;\n```';
  const suggesting = { ...threadComment('1'), body };

  it('keeps the original lines, commit and code of an outdated thread', async () => {
    github.threads.push({
      ...thread([suggesting]),
      isOutdated: true,
      line: null,
      startLine: null,
      originalLine: 12,
      originalStartLine: 10,
    });

    const { threads } = await read();

    expect(threads).toMatchObject([
      {
        isOutdated: true,
        lines: null,
        originalLines: { startLine: 10, endLine: 12 },
        originalCommit: 'b'.repeat(40),
      },
    ]);
    expect(threads[0].records[0].suggestions).toStrictEqual([
      { code: '  const a = 1;\n', isExact: true },
    ]);
  });

  it('starts at the end line when there is no start line', async () => {
    github.threads.push({ ...thread([suggesting]), line: 10, startLine: null });

    const { threads } = await read();

    expect(threads[0].lines).toStrictEqual({ startLine: 10, endLine: 10 });
  });

  it.each([
    ['a file thread', { subjectType: 'FILE' as const }],
    ['a thread on the left side', { diffSide: 'LEFT' as const }],
    ['a thread that starts on the left side', { startDiffSide: 'LEFT' as const }],
  ])('takes no suggestion from %s', async (_case, fields) => {
    github.threads.push({ ...thread([suggesting]), ...fields });

    const { threads } = await read();

    expect(threads[0].records[0]).toMatchObject({ suggestions: [], text: body });
  });
});

describe('a comment the parser cannot take', () => {
  it('gets a note, and the comment after it still comes back', async () => {
    github.threads.push(
      thread([{ ...threadComment('1'), body: '>'.repeat(65_536) }, threadComment('2')])
    );

    const { threads } = await read();

    expect(threads[0].records).toMatchObject([
      {
        id: 1n,
        suggestions: [{ code: null, note: 'left out: the comment could not be parsed' }],
      },
      { id: 2n, suggestions: [] },
    ]);
  });
});

describe('the count of left out comments', () => {
  let logged: jest.Spied<typeof Logger.prototype.log>;

  beforeEach(() => {
    logged = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    logged.mockRestore();
  });

  it('is logged in one line', async () => {
    github.mainThread.push({ ...comment('1'), author: null });
    github.threads.push(thread([{ ...threadComment('2'), isMinimized: true }]));

    await read();

    expect(logged.mock.calls).toStrictEqual([['acme/shop#7: left out 2 comments']]);
  });

  it('is not logged when nothing was left out', async () => {
    github.mainThread.push(comment('1'));

    await read();

    expect(logged).not.toHaveBeenCalled();
  });
});

describe('a thread without comments', () => {
  it('is skipped', async () => {
    github.threads.push(thread([]));

    await expect(read()).resolves.toMatchObject({ threads: [] });
  });
});

describe('a request for a review', () => {
  it('is not read, unlike a comment that only mentions the command', async () => {
    github.mainThread.push(
      { ...comment('1'), body: ' /mv-review\n' },
      { ...comment('2'), body: 'Run /mv-review later' }
    );

    const { mainThread } = await read();

    expect(mainThread.map(({ id }) => id)).toStrictEqual([2n]);
  });
});
