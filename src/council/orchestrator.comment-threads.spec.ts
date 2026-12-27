import { RetryableError } from '#src/common/retryable-error.js';

import {
  addEarlierCase,
  answerOld,
  claim,
  claimsAnswer,
  defense,
  evaluation,
  fakeCouncil,
  mutatedThreads,
  verdict,
} from '../../test/helpers/fakeCouncil.js';

import type { FakeComment } from '../../test/helpers/fakeGitHub.js';

let council: Awaited<ReturnType<typeof fakeCouncil>>;

beforeEach(async () => {
  council = await fakeCouncil();
});

afterEach(async () => {
  await council.close();
});

const writtenAt = '2026-01-01T00:00:00Z';

const comment = (id: number, body: string, fields: Partial<FakeComment> = {}): FakeComment => ({
  fullDatabaseId: String(id),
  body,
  viewerDidAuthor: false,
  author: { __typename: 'User', login: 'ann' },
  createdAt: writtenAt,
  updatedAt: writtenAt,
  isMinimized: false,
  ...fields,
});

/** A review thread `thread-<id>` that somebody else started. */
const addThread = (id: number) =>
  council.github.threads.push({
    id: `thread-${id}`,
    path: 'src/a.ts',
    subjectType: 'LINE',
    diffSide: 'RIGHT',
    comments: [comment(id, `Remark ${id}.`)],
  });

const fromComment = (ref: string, fields: object = {}) =>
  claim(`From ${ref}`, { sourceComment: ref, ...fields });

/** What the council wrote in a thread, without the markers. */
const councilReplies = (threadId: string) =>
  council.github.threads
    .find(({ id }) => id === threadId)!
    .comments.slice(1)
    .filter(({ viewerDidAuthor }) => viewerDidAuthor)
    .map(({ body }) => body.replace(/\n\n<!--.*$/s, ''));

const threadIds = () => council.github.threads.map(({ id }) => id);

const run = async (...answers: object[]) => {
  const id = await council.createCase();
  council.answers.push(...answers);
  await council.orchestrator.run(id);

  return id;
};

const introductionOf = (id: number, code: string, ref: string) =>
  `🔍 Prosecutor\n\n**${code} (WARNING): From ${ref}** (Case ${id})\n\nFrom ${ref} is wrong.`;

/** The attorney defends, the prosecutor insists, the judge dismisses. */
const dismissal = (code: string) => [
  defense([code, 'DEFENDED']),
  evaluation([code, 'UPHELD']),
  verdict('Done.', [code, 'DISMISSED']),
];

describe("a claim from somebody else's thread", () => {
  it('is debated there, and the thread is left as it is when the claim is dismissed', async () => {
    addThread(500);
    council.config.max_turns = 3;

    const id = await run(claimsAnswer(fromComment('R1')), ...dismissal('C1'));

    expect(councilReplies('thread-500').slice(0, 2)).toStrictEqual([
      introductionOf(id, 'C1', 'R1'),
      expect.stringMatching(/^🛡️ Attorney\n\n\*\*C1: DEFENDED\*\*/),
    ]);
    expect(threadIds()).toStrictEqual(['thread-500']);
    expect(mutatedThreads(council.github)).toStrictEqual([]);
  });

  it('gets the follow-up reply when a later case finds it fixed, and no mutation', async () => {
    addThread(500);
    await run(claimsAnswer(fromComment('R1')), defense(['C1', 'CONCEDED']), verdict('Done.'));
    const before = councilReplies('thread-500').length;

    const id = await run(answerOld([['C1', 'FIXED']]), verdict('Fixed.'));

    expect(councilReplies('thread-500').slice(before)).toStrictEqual([
      `🔍 Prosecutor\n\n**C1: FIXED** (Case ${id})\n\nC1: FIXED.`,
    ]);
    expect(mutatedThreads(council.github)).toStrictEqual([]);
  });

  it('is introduced beside a carried claim that is answered', async () => {
    await addEarlierCase(council, 'RESOLVED_CHANGES_REQUESTED', ['C1', 'CONCEDED']);
    addThread(500);
    const id = await council.createCase();
    council.answers.push(answerOld([['C1', 'NOT_FIXED']], fromComment('R1')));

    await expect(council.orchestrator.run(id)).rejects.toThrow('no answer queued');

    expect(councilReplies('old-C1')).toStrictEqual([
      `🔍 Prosecutor\n\n**C1: NOT FIXED** (Case ${id})\n\nC1: NOT_FIXED.`,
    ]);
    expect(councilReplies('thread-500')).toStrictEqual([introductionOf(id, 'C2', 'R1')]);
  });

  it('gets nothing when the limit of 20 cuts the claim', async () => {
    addThread(500);
    const fillers = Array.from({ length: 20 }, (_, i) => claim(`Filler ${i}`));
    const id = await council.createCase();
    council.answers.push(claimsAnswer(...fillers, fromComment('R1', { severity: 'NIT' })));

    await expect(council.orchestrator.run(id)).rejects.toThrow('no answer queued');

    expect(councilReplies('thread-500')).toStrictEqual([]);
    expect(mutatedThreads(council.github)).toStrictEqual([]);
  });
});

/** An earlier case dropped C1; its thread `old-C1` then gets these replies. */
const droppedCouncilThread = async (...replies: FakeComment[]) => {
  await addEarlierCase(council, 'RESOLVED_APPROVED', ['C1', 'DISMISSED']);
  Object.assign(council.github.threads[0], {
    path: 'src/a.ts',
    subjectType: 'LINE',
    diffSide: 'RIGHT',
    isResolved: false,
  });
  // As GitHub sends the council's own comment: only that it is its own keeps it from the roles.
  Object.assign(council.github.threads[0].comments[0], {
    author: { __typename: 'Bot', login: 'council' },
    createdAt: writtenAt,
    updatedAt: writtenAt,
  });
  council.github.threads[0].comments.push(...replies);
};

const mutations = () =>
  council.github.requests
    .map(({ body }) => String((body as { query?: string } | undefined)?.query))
    .filter((query) => query.startsWith('mutation'));

describe('a council thread that was dropped', () => {
  it('gets the reply of a claim from it and is reopened', async () => {
    await droppedCouncilThread(comment(50, 'Still broken.'));
    const id = await council.createCase();
    council.answers.push(claimsAnswer(fromComment('R1')));

    await expect(council.orchestrator.run(id)).rejects.toThrow('no answer queued');

    expect(councilReplies('old-C1')).toStrictEqual([introductionOf(id, 'C1', 'R1')]);
    expect(mutatedThreads(council.github)).toStrictEqual(['old-C1']);
    expect(mutations()).toStrictEqual([expect.stringContaining('unresolveReviewThread')]);
  });

  it('is left alone when somebody reopened it without a comment', async () => {
    await droppedCouncilThread();

    await run(claimsAnswer(), verdict('Done.'));

    expect(council.calls[0].prompt).not.toContain('"R1"');
    expect(councilReplies('old-C1')).toStrictEqual([]);
    expect(mutatedThreads(council.github)).toStrictEqual([]);
  });
});

describe('a claim from a main comment', () => {
  it('opens a council thread, and the final review links the comment', async () => {
    council.github.mainThread.push(comment(1, 'Main.'));

    const id = await run(
      claimsAnswer(fromComment('R1')),
      defense(['C1', 'CONCEDED']),
      verdict('Done.')
    );

    const [thread] = council.github.threads;
    expect(thread.comments[0].body).toContain(`**C1 (WARNING): From R1**`);
    expect(council.github.reviews[0].body).toContain(
      `([comment](https://github.com/acme/shop/pull/7#issuecomment-1))`
    );
    await expect(council.docket.load(id)).resolves.toMatchObject({
      claims: [{ githubThreadId: thread.id, isCouncilThread: true }],
    });
  });
});

describe('a comment that no claim takes up', () => {
  it('gets no reply', async () => {
    addThread(500);

    await run(claimsAnswer(claim('Fault')), defense(['C1', 'CONCEDED']), verdict('Done.'));

    expect(councilReplies('thread-500')).toStrictEqual([]);
  });
});

describe('a run that fails after the first reply', () => {
  it('posts no second one when it resumes', async () => {
    await droppedCouncilThread(comment(50, 'Still broken.'));
    // The reply is posted, then reopening its thread fails.
    council.github.failMutation('RATE_LIMITED');
    const id = await council.createCase();
    council.answers.push(claimsAnswer(fromComment('R1')));
    await expect(council.orchestrator.run(id)).rejects.toThrow(RetryableError);
    expect(councilReplies('old-C1')).toHaveLength(1);

    await expect(council.orchestrator.run(id)).rejects.toThrow('no answer queued');

    expect(councilReplies('old-C1')).toStrictEqual([introductionOf(id, 'C1', 'R1')]);
  });
});
