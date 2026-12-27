import { selectComments } from './comment-budget.js';

import type { CommentRecord, PullRequestRecords, ThreadRecords } from './stenographer.service.js';

const pullRequest = { repo: 'acme/shop', prNumber: 7 };

const day = (number: number) => `2026-01-${String(number).padStart(2, '0')}T00:00:00Z`;

const comment = (id: number, fields: Partial<CommentRecord> = {}): CommentRecord => ({
  id: BigInt(id),
  author: { login: 'ann', isBot: false },
  createdAt: day(1),
  updatedAt: day(1),
  text: `comment ${id}`,
  ...fields,
});

const thread = (
  threadId: string,
  comments: CommentRecord[],
  fields: Partial<ThreadRecords> = {}
): ThreadRecords => ({
  threadId,
  rootCommentId: 100n,
  isStartedByCouncil: false,
  isResolved: false,
  resolvedBy: null,
  isOutdated: false,
  path: 'src/a.ts',
  subjectType: 'LINE',
  side: 'RIGHT',
  lines: { startLine: 3, endLine: 4 },
  originalLines: null,
  originalCommit: null,
  records: comments.map((record) => ({ ...record, suggestions: [] })),
  ...fields,
});

const review = (id: number, fields: Partial<CommentRecord> = {}) => ({
  ...comment(id, fields),
  state: 'COMMENTED' as const,
  commit: null,
});

const select = (
  records: Partial<PullRequestRecords>,
  {
    carried = [],
    alreadyRead = {},
  }: { carried?: string[]; alreadyRead?: Record<string, string> } = {}
) =>
  selectComments(
    { threads: [], mainThread: [], reviews: [], ...records },
    new Set(carried),
    alreadyRead,
    pullRequest
  );

const textsOf = (comments: { text: string }[]) => comments.map(({ text }) => text);

const filling = (bytes: number) => 'x'.repeat(bytes);

/** A text that makes the JSON of a main comment's entry exactly `bytes` long. */
const textForEntryOf = (bytes: number) => {
  const empty = { author: 'ann', isBot: false, writtenAt: day(1), text: '' };

  return filling(bytes - JSON.stringify(empty).length);
};

/** The same for a reply in a thread of `thread()`, whose entry also has the place. */
const textForReplyEntryOf = (bytes: number) => {
  const empty = {
    author: 'ann',
    isBot: false,
    writtenAt: day(1),
    text: '',
    path: 'src/a.ts',
    lines: { startLine: 3, endLine: 4 },
  };

  return filling(bytes - JSON.stringify(empty).length);
};

describe('selectComments size limits', () => {
  it('drops the oldest of 31,000 bytes of replies, although 60,000 are not used', () => {
    const replies = [1, 2, 3, 4].map((id) =>
      comment(id, { createdAt: day(id), updatedAt: day(id), text: filling(7750) })
    );
    const selected = select({ threads: [thread('T1', replies)] }, { carried: ['T1'] });

    expect(selected.repliesByThread.get('T1')?.map(({ writtenAt }) => writtenAt)).toStrictEqual([
      day(2),
      day(3),
      day(4),
    ]);
    expect(selected.leftOut).toBe(1);
  });

  it('gives the replies 30,000 bytes and not one more', () => {
    const replyOf = (bytes: number) =>
      select(
        { threads: [thread('T1', [comment(1, { text: textForReplyEntryOf(bytes) })])] },
        { carried: ['T1'] }
      );

    expect(replyOf(30_000).repliesByThread.get('T1')).toHaveLength(1);
    expect(replyOf(30_001).repliesByThread.size).toBe(0);
    expect(replyOf(30_001).leftOut).toBe(1);
  });

  it('gives the replies of all carried threads one limit of 30,000 bytes', () => {
    const replyOf = (id: number) =>
      comment(id, { updatedAt: day(id), text: textForReplyEntryOf(15_500) });
    const selected = select(
      { threads: [thread('T1', [replyOf(1)]), thread('T2', [replyOf(2)])] },
      { carried: ['T1', 'T2'] }
    );

    expect([...selected.repliesByThread.keys()]).toStrictEqual(['T2']);
    expect(selected.repliesByThread.get('T2')).toHaveLength(1);
    expect(selected.leftOut).toBe(1);
  });

  it('gives other comments 50,000 bytes after 10,000 bytes of replies', () => {
    const reply = comment(1, { text: textForReplyEntryOf(10_000) });
    const others = [2, 3, 4, 5, 6, 7].map((id) =>
      comment(id, { updatedAt: day(10 - id), text: textForEntryOf(10_000) })
    );
    const selected = select(
      { threads: [thread('T1', [reply])], mainThread: others },
      { carried: ['T1'] }
    );

    expect(selected.repliesByThread.get('T1')).toHaveLength(1);
    expect(selected.comments).toHaveLength(5);
    expect(selected.readComments).not.toHaveProperty(['main:7']);

    const otherOf = (bytes: number) =>
      select(
        {
          threads: [thread('T1', [reply])],
          mainThread: [comment(2, { text: textForEntryOf(bytes) })],
        },
        { carried: ['T1'] }
      );

    expect(otherOf(50_000).comments).toHaveLength(1);
    expect(otherOf(50_001).comments).toHaveLength(0);
    expect(otherOf(50_001).leftOut).toBe(1);
  });

  it('takes only the chosen replies from what other comments get', () => {
    const replies = [1, 2].map((id) => comment(id, { text: textForReplyEntryOf(20_000) }));
    const otherOf = (bytes: number) =>
      select(
        {
          threads: [thread('T1', replies)],
          mainThread: [comment(3, { text: textForEntryOf(bytes) })],
        },
        { carried: ['T1'] }
      );

    expect(otherOf(40_000).comments).toHaveLength(1);
    expect(otherOf(40_000).leftOut).toBe(1);
    expect(otherOf(40_001).comments).toHaveLength(0);
    expect(otherOf(40_001).leftOut).toBe(2);
  });

  it('counts the size in bytes, not in characters', () => {
    const repliesOf = (character: string) =>
      select(
        { threads: [thread('T1', [comment(1, { text: character.repeat(25_000) })])] },
        { carried: ['T1'] }
      );

    expect(repliesOf('x').repliesByThread.get('T1')).toHaveLength(1);
    expect(repliesOf('é').repliesByThread.size).toBe(0);
    expect(repliesOf('é').leftOut).toBe(1);
  });

  it('skips a newest comment that does not fit and still chooses the next one', () => {
    const selected = select({
      mainThread: [comment(1, { updatedAt: day(2), text: textForEntryOf(70_000) }), comment(2)],
    });

    expect(textsOf(selected.comments)).toStrictEqual(['comment 2']);
    expect(selected.leftOut).toBe(1);
    expect(selected.readComments).toStrictEqual({ 'main:2': day(1) });
  });
});

describe('selectComments', () => {
  it('chooses a comment read before only when it was edited since', () => {
    const selected = select(
      { mainThread: [comment(1), comment(2, { updatedAt: day(3) })] },
      { alreadyRead: { 'main:1': day(1), 'main:2': day(2) } }
    );

    expect(textsOf(selected.comments)).toStrictEqual(['comment 2']);
    expect(selected.readComments).toStrictEqual({ 'main:1': day(1), 'main:2': day(3) });
  });

  it('leaves out an unchanged comment in a carried thread too', () => {
    const replies = [comment(1), comment(2, { updatedAt: day(3) }), comment(3)];
    const selected = select(
      { threads: [thread('T1', replies)] },
      { carried: ['T1'], alreadyRead: { 'thread:1': day(1), 'thread:2': day(2) } }
    );

    expect(selected.repliesByThread.get('T1')?.map(({ text }) => text)).toStrictEqual([
      'comment 2',
      'comment 3',
    ]);
  });

  it('keeps a thread comment, a main comment and a review with the same id apart', () => {
    const selected = select(
      { threads: [thread('T1', [comment(5)])], mainThread: [comment(5)], reviews: [review(5)] },
      { alreadyRead: { 'main:5': day(1) } }
    );

    expect(selected.comments).toHaveLength(2);
    expect(selected.readComments).toStrictEqual({
      'thread:5': day(1),
      'main:5': day(1),
      'review:5': day(1),
    });
  });

  it('files a reply in a carried thread under the thread and gives any other comment a ref', () => {
    const selected = select(
      {
        threads: [
          thread('T1', [comment(1)]),
          thread('T2', [comment(2)], { rootCommentId: 200n, isStartedByCouncil: true }),
          thread('T3', [comment(3)], { rootCommentId: 300n, isStartedByCouncil: false }),
        ],
      },
      { carried: ['T1'] }
    );
    const entry = {
      author: 'ann',
      isBot: false,
      writtenAt: day(1),
      path: 'src/a.ts',
      lines: { startLine: 3, endLine: 4 },
    };

    expect(selected.repliesByThread).toStrictEqual(
      new Map([['T1', [{ ...entry, text: 'comment 1' }]]])
    );
    expect(selected.comments).toStrictEqual([
      { ...entry, ref: 'R1', text: 'comment 2' },
      { ...entry, ref: 'R2', text: 'comment 3' },
    ]);
    expect(selected.sources).toStrictEqual(
      new Map([
        [
          'R1',
          {
            kind: 'thread',
            threadId: 'T2',
            rootCommentId: 200n,
            path: 'src/a.ts',
            isCouncilThread: true,
          },
        ],
        [
          'R2',
          {
            kind: 'thread',
            threadId: 'T3',
            rootCommentId: 300n,
            path: 'src/a.ts',
            isCouncilThread: false,
          },
        ],
      ])
    );
  });

  it('gives the refs in the order the comments were written, not edited', () => {
    const selected = select({
      mainThread: [
        comment(1, { createdAt: day(2), updatedAt: day(3) }),
        comment(2, { createdAt: day(1), updatedAt: day(4) }),
        comment(3, { createdAt: day(3), updatedAt: day(3) }),
      ],
    });

    expect(
      selected.comments.map(({ ref, writtenAt, text }) => [ref, writtenAt, text])
    ).toStrictEqual([
      ['R1', day(1), 'comment 2'],
      ['R2', day(2), 'comment 1'],
      ['R3', day(3), 'comment 3'],
    ]);
  });

  it('builds the URL of a main comment and of a review from the pull request and the id', () => {
    const selected = select({
      mainThread: [comment(5, { createdAt: day(2), text: 'main' })],
      reviews: [review(5, { createdAt: day(1), text: 'review' })],
    });

    expect(selected.comments.map(({ ref, text }) => [ref, text])).toStrictEqual([
      ['R1', 'review'],
      ['R2', 'main'],
    ]);
    expect(selected.sources).toStrictEqual(
      new Map([
        ['R1', { kind: 'review', url: 'https://github.com/acme/shop/pull/7#pullrequestreview-5' }],
        ['R2', { kind: 'main', url: 'https://github.com/acme/shop/pull/7#issuecomment-5' }],
      ])
    );
  });

  it('leaves out a resolved and an open council thread without new comments', () => {
    const selected = select(
      {
        threads: [
          thread('T1', [comment(1)], { isStartedByCouncil: true, isResolved: true }),
          thread('T2', [comment(2)], { isStartedByCouncil: true }),
          thread('T3', [comment(3)], { isStartedByCouncil: true }),
          thread('T4', [comment(4)], { isStartedByCouncil: true, isResolved: true }),
        ],
      },
      { alreadyRead: { 'thread:1': day(1), 'thread:2': day(1) } }
    );

    expect(textsOf(selected.comments)).toStrictEqual(['comment 3', 'comment 4']);
    expect(selected.repliesByThread.size).toBe(0);
    expect(selected.leftOut).toBe(0);
  });

  it('keeps the earlier keys among the read comments', () => {
    const selected = select({ mainThread: [comment(2)] }, { alreadyRead: { 'main:1': day(1) } });

    expect(selected.readComments).toStrictEqual({ 'main:1': day(1), 'main:2': day(1) });
  });

  it('breaks a tie of times by the id', () => {
    const tooBigTogether = [1, 2].map((id) => comment(id, { text: textForEntryOf(40_000) }));
    const bothFit = select({ mainThread: [comment(4), comment(3)] });
    const oneFits = select({ mainThread: tooBigTogether });

    expect(textsOf(bothFit.comments)).toStrictEqual(['comment 3', 'comment 4']);
    expect(Object.keys(oneFits.readComments)).toStrictEqual(['main:2']);
  });

  it('passes on the suggestions of a thread comment and counts them in its size', () => {
    const suggesting = (code: string) =>
      select({
        threads: [
          thread('T1', [], {
            records: [
              {
                ...comment(1, { author: { login: 'bot', isBot: true } }),
                suggestions: [{ code, isExact: true }],
              },
            ],
          }),
        ],
      });

    expect(suggesting('fix\n').comments).toMatchObject([
      { author: 'bot', isBot: true, suggestions: [{ code: 'fix\n', isExact: true }] },
    ]);
    expect(suggesting(filling(60_000)).leftOut).toBe(1);
  });
});
