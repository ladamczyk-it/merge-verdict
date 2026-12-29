import { RetryableError } from '#src/common/retryable-error.js';
import { parseDiff } from '#src/git/diff-lines.js';

import {
  addEarlierCase,
  answerOld,
  beforeEachPost,
  claim,
  claimsAnswer,
  defense,
  diffText,
  evaluation,
  facts,
  fakeVerdict,
  fillers,
  followUpDiffText,
  fromComment,
  verdict,
} from '../../test/helpers/fakeVerdict.js';

import type { FakeComment, FakeThread } from '../../test/helpers/fakeGitHub.js';

let court: Awaited<ReturnType<typeof fakeVerdict>>;

beforeEach(async () => {
  court = await fakeVerdict();
});

afterEach(async () => {
  await court.close();
});

const writtenAt = '2026-01-01T00:00:00Z';

const comment = (
  id: number,
  login: string,
  body: string,
  fields: Partial<FakeComment> = {}
): FakeComment => ({
  fullDatabaseId: String(id),
  body,
  viewerDidAuthor: false,
  author: { __typename: 'User', login },
  createdAt: writtenAt,
  updatedAt: writtenAt,
  isMinimized: false,
  ...fields,
});

const bot = { author: { __typename: 'Bot', login: 'linter' } };

/** A first case that ends with the judge's court. */
const runToVerdict = async (id: number) => {
  court.answers.push(claimsAnswer(), verdict('Done.'));
  await court.orchestrator.run(id);
};

const promptOf = (task: string) => court.calls.findLast((call) => call.task === task)!.prompt;

describe('turn 1 with comments', () => {
  it('shows the prosecutor the comments of writers and bots only', async () => {
    court.github.permissions = { reader: 'read' };
    court.github.mainThread.push(
      comment(1, 'ann', 'Writer remark.'),
      comment(2, 'linter', 'Bot remark.', bot),
      comment(3, 'reader', 'Outsider remark.')
    );

    await runToVerdict(await court.createCase());

    expect(promptOf('claims')).toContain('Writer remark.');
    expect(promptOf('claims')).toContain('Bot remark.');
    expect(promptOf('claims')).not.toContain('Outsider remark.');
  });

  it('shows the next case only what was written after the last summary read', async () => {
    court.github.mainThread.push(comment(1, 'ann', 'Read before.'));
    await runToVerdict(await court.createCase());
    court.github.mainThread.push(comment(2, 'ann', 'Written since.'));

    await runToVerdict(await court.createCase());

    expect(promptOf('claims')).toContain('Written since.');
    expect(promptOf('claims')).not.toContain('Read before.');
  });

  it('shows again what only a superseded case read', async () => {
    court.github.mainThread.push(comment(1, 'ann', 'Read by a cut-off case.'));
    const superseded = await court.createCase();
    court.answers.push(claimsAnswer());
    await expect(court.orchestrator.run(superseded)).rejects.toThrow('no answer queued');
    await court.prisma.case.update({
      where: { id: superseded },
      data: { status: 'SUPERSEDED' },
    });

    await runToVerdict(await court.createCase());

    expect(promptOf('claims')).toContain('Read by a cut-off case.');
  });
});

/** An earlier case that conceded C1, then these replies in its thread. */
const concededCaseWithReplies = async (...replies: FakeComment[]) => {
  await addEarlierCase(court, 'RESOLVED_CHANGES_REQUESTED', ['C1', 'CONCEDED']);
  court.github.threads[0].comments.push(...replies);

  return court.createCase();
};

/** Runs until turn 3, for which no answer is queued. */
const runTwoTurns = async (id: number, attorneyStatus: string, fields?: object) => {
  court.answers.push(answerOld([['C1', 'NOT_FIXED']]), defense(['C1', attorneyStatus, fields]));
  await expect(court.orchestrator.run(id)).rejects.toThrow('no answer queued');
};

const savedClaims = async (id: number) => (await court.docket.load(id))?.claims;

describe('replies on a carried claim', () => {
  it('opens the full debate after a reply by a person', async () => {
    const id = await concededCaseWithReplies(comment(50, 'ann', 'I disagree.'));

    await runTwoTurns(id, 'MITIGATED', { proposedSeverity: 'NIT' });

    await expect(savedClaims(id)).resolves.toMatchObject([
      { code: 'C1', isFixOnly: false, status: 'MITIGATED' },
    ]);
  });

  it('keeps it fix-only after a reply by a bot, which is shown', async () => {
    const id = await concededCaseWithReplies(comment(50, 'linter', 'Lint says no.', bot));

    await runTwoTurns(id, 'CONCEDED');

    expect(court.calls[0].prompt).toContain('Lint says no.');
    await expect(savedClaims(id)).resolves.toMatchObject([{ code: 'C1', isFixOnly: true }]);
  });

  it('counts a person who replied after a bot', async () => {
    const id = await concededCaseWithReplies(
      comment(50, 'linter', 'Lint says no.', bot),
      comment(51, 'ann', 'I disagree.', { createdAt: '2026-01-02T00:00:00Z' })
    );

    await runTwoTurns(id, 'MITIGATED', { proposedSeverity: 'NIT' });

    await expect(savedClaims(id)).resolves.toMatchObject([{ isFixOnly: false }]);
  });

  it('stays fix-only when the last summary already read the reply', async () => {
    const id = await concededCaseWithReplies(comment(50, 'ann', 'I disagree.'));
    await court.prisma.caseEvent.updateMany({
      where: { case: { repo: 'acme/shop', prNumber: 7 } },
      data: {
        payload: {
          claims: [],
          scope: { coverage: facts.coverage, ignoredFiles: [], droppedSeverities: [] },
          readComments: { 'thread:50': writtenAt },
        },
      },
    });

    await runTwoTurns(id, 'CONCEDED');

    expect(court.calls[0].prompt).not.toContain('I disagree.');
    await expect(savedClaims(id)).resolves.toMatchObject([{ isFixOnly: true }]);
  });
});

/** A review thread whose first comment is `root`. */
const thread = (root: FakeComment, path = 'src/a.ts', ...replies: FakeComment[]): FakeThread => ({
  id: `thread-${root.fullDatabaseId}`,
  path,
  subjectType: 'LINE',
  diffSide: 'RIGHT',
  comments: [root, ...replies],
});

const review = (id: number, login: string, body: string): FakeComment =>
  comment(id, login, body, { state: 'COMMENTED', commit: null });

/** Runs through turn 1; turn 2 has no answer queued. */
const runClaims = async (id: number, ...claims: object[]) => {
  court.answers.push(claimsAnswer(...claims));
  await expect(court.orchestrator.run(id)).rejects.toThrow('no answer queued');
};

const opened = {
  isExistingThread: false,
  isCourtThread: true,
  // Posted: a new thread was opened for it.
  githubThreadId: expect.any(String) as unknown,
};
const inThread = { isExistingThread: true, sourceCommentUrl: null };
const pullRequestPage = 'https://github.com/acme/shop/pull/7';

describe('a claim from a comment', () => {
  it.each([
    ['no comment', () => undefined, undefined, { ...opened, sourceCommentUrl: null }],
    [
      'a main comment',
      () => court.github.mainThread.push(comment(1, 'ann', 'Main.')),
      'R1',
      { ...opened, sourceCommentUrl: `${pullRequestPage}#issuecomment-1` },
    ],
    [
      'a review',
      () => court.github.reviews.push(review(2, 'ann', 'Review.')),
      'R1',
      { ...opened, sourceCommentUrl: `${pullRequestPage}#pullrequestreview-2` },
    ],
    [
      'a thread somebody else started',
      () => court.github.threads.push(thread(comment(500, 'ann', 'Theirs.'))),
      'R1',
      {
        ...inThread,
        isCourtThread: false,
        githubThreadId: 'thread-500',
        githubRootCommentId: 500n,
      },
    ],
    [
      'a court thread dropped earlier',
      () =>
        court.github.threads.push(
          thread(
            comment(600, 'merge-verdict', 'Ours.', { viewerDidAuthor: true }),
            'src/a.ts',
            comment(601, 'ann', 'Still broken.')
          )
        ),
      'R1',
      {
        ...inThread,
        isCourtThread: true,
        githubThreadId: 'thread-600',
        githubRootCommentId: 600n,
      },
    ],
  ])('saves the claim from %s', async (_source, write, sourceComment, saved) => {
    write();
    const id = await court.createCase();

    await runClaims(id, claim('Fault', { sourceComment }));

    await expect(savedClaims(id)).resolves.toMatchObject([{ code: 'C1', ...saved }]);
  });
});

const emptyDiff = { text: '', facts, files: new Map() };
const tasks = () => court.calls.map(({ task }) => task);

const turnOnePayload = async (id: number) => (await court.docket.load(id))?.events[0].payload;

describe('who opens on an empty diff', () => {
  it('is the prosecutor when a comment is chosen', async () => {
    court.git.diff.mockResolvedValue(emptyDiff);
    court.github.mainThread.push(comment(1, 'ann', 'Main.'));

    await runToVerdict(await court.createCase());

    expect(tasks()).toStrictEqual(['claims', 'verdict']);
  });

  it('is the judge otherwise, who saves the keys the last case had', async () => {
    court.github.permissions = { reader: 'read' };
    court.github.mainThread.push(comment(1, 'ann', 'Read before.'));
    await runToVerdict(await court.createCase());
    court.github.mainThread.push(comment(2, 'reader', 'Outsider remark.'));
    court.git.diffFollowUp.mockResolvedValue({ ...emptyDiff, isIncremental: true });
    const id = await court.createCase();
    court.answers.push(verdict('Nothing new.'));

    await court.orchestrator.run(id);

    expect(tasks()).toStrictEqual(['claims', 'verdict', 'verdict']);
    await expect(turnOnePayload(id)).resolves.toMatchObject({
      readComments: { 'main:1': writtenAt },
    });
  });
});

describe('the replies of turn 1 in later turns', () => {
  it('keep their first text, under the new claim code', async () => {
    court.config.max_turns = 3;
    // Carried as C1, so only the new code finds the reply.
    await addEarlierCase(court, 'RESOLVED_CHANGES_REQUESTED', ['C3', 'CONCEDED']);
    const reply = comment(50, 'ann', 'Old words.');
    court.github.threads[0].comments.push(reply);
    const id = await court.createCase();
    court.answers.push(answerOld([['C1', 'NOT_FIXED']]));
    await expect(court.orchestrator.run(id)).rejects.toThrow('no answer queued');
    Object.assign(reply, { body: 'New words.', updatedAt: '2026-01-02T00:00:00Z' });
    court.calls.length = 0;
    court.answers.push(
      defense(['C1', 'DEFENDED']),
      evaluation(['C1', 'UPHELD']),
      verdict('Still there.', ['C1', 'SUSTAINED'])
    );

    await court.orchestrator.run(id);

    expect(tasks()).toStrictEqual(['defense', 'evaluation', 'verdict']);

    for (const { prompt } of court.calls) {
      expect(prompt).toContain('Old words.');
      expect(prompt).not.toContain('New words.');
    }
  });
});

const savedScope = async (id: number) =>
  ((await turnOnePayload(id)) as { scope?: object } | undefined)?.scope;

const later = { createdAt: '2026-01-02T00:00:00Z' };

/** R1 and R2 are one thread. */
const threadOfTwo = () =>
  thread(comment(500, 'ann', 'First.'), 'src/a.ts', comment(501, 'ann', 'Second.', later));

describe('comments the summary reports', () => {
  it.each([
    [
      'two comments of one thread and one claim from the first',
      () => court.github.threads.push(threadOfTwo()),
      0,
    ],
    [
      'two main comments and a claim from the first',
      () =>
        court.github.mainThread.push(
          comment(1, 'ann', 'First.'),
          comment(2, 'ann', 'Second.', later)
        ),
      1,
    ],
  ])('counts those not taken up: %s', async (_case, write, commentsNotTakenUp) => {
    write();
    const id = await court.createCase();

    await runClaims(id, fromComment('R1'));

    await expect(savedScope(id)).resolves.toMatchObject({ commentsNotTakenUp });
  });

  it('counts the comment of a claim cut by the limit of 20', async () => {
    court.github.mainThread.push(comment(1, 'ann', 'Main.'));
    const id = await court.createCase();

    await runClaims(id, ...fillers(20), fromComment('R1', { severity: 'NIT' }));

    await expect(savedScope(id)).resolves.toMatchObject({ commentsNotTakenUp: 1 });
  });

  it.each([
    ['the prosecutor', diffText, claimsAnswer()],
    ['the judge', '', verdict('Nothing to rule on.')],
  ])('saves how many were left out for size when %s opens', async (_opener, text, answer) => {
    court.git.diff.mockResolvedValue({ text, facts, files: parseDiff(text) });

    // One suggestion this long is more than the whole budget of 60 000 bytes.
    const huge = `\`\`\`suggestion\n${'\u{1F600}\n'.repeat(3300)}\`\`\``;
    court.github.threads.push(thread(comment(500, 'ann', Array(5).fill(huge).join('\n'))));
    const id = await court.createCase();
    // The prosecutor raised no claim, so the judge is next either way.
    court.answers.push(answer, verdict('Done.'));

    await court.orchestrator.run(id);

    await expect(savedScope(id)).resolves.toMatchObject({ commentsLeftOut: 1 });
  });
});

describe('what a claim from a comment may name', () => {
  it.each([
    ['an unknown ref', [fromComment('R9')]],
    ['one thread twice', [fromComment('R1'), fromComment('R2')]],
  ])('refuses %s', async (_case, claims) => {
    court.github.threads.push(threadOfTwo());
    const id = await court.createCase();
    court.answers.push(claimsAnswer(...claims));

    await expect(court.orchestrator.run(id)).rejects.toThrow(RetryableError);

    await expect(court.docket.load(id)).resolves.toMatchObject({ claims: [], events: [] });
  });

  it('takes one thread twice when the limit of 20 cuts the second claim', async () => {
    court.github.threads.push(threadOfTwo());
    const id = await court.createCase();

    await runClaims(id, ...fillers(19), fromComment('R1'), fromComment('R2', { severity: 'NIT' }));

    await expect(savedClaims(id)).resolves.toHaveLength(20);
  });

  it("takes a thread claim on the thread's own path, outside the diff", async () => {
    court.github.threads.push(thread(comment(500, 'ann', 'Theirs.'), 'src/old.ts'));
    const id = await court.createCase();

    await runClaims(id, fromComment('R1', { file: 'src/old.ts' }));

    await expect(savedClaims(id)).resolves.toMatchObject([{ filePath: 'src/old.ts' }]);
  });

  it('takes a claim on a file that only the whole diff has, on an incremental run', async () => {
    await runToVerdict(await court.createCase());
    court.github.mainThread.push(comment(1, 'ann', 'Main.'));
    const whole = diffText + diffText.replaceAll('src/a.ts', 'src/b.ts');
    court.git.diffFollowUp.mockResolvedValue({
      text: followUpDiffText,
      facts,
      files: parseDiff(whole),
      isIncremental: true,
    });
    const id = await court.createCase();

    await runClaims(id, fromComment('R1', { file: 'src/b.ts' }));

    await expect(savedClaims(id)).resolves.toMatchObject([{ filePath: 'src/b.ts' }]);
  });
});

describe('reading the comments', () => {
  it('rejects with no turn saved when GitHub fails, and reads again on the retry', async () => {
    court.github.mainThread.push(comment(1, 'ann', 'Main.'));
    // Queued at the checkout, so that the state query before it does not take the failure.
    court.git.checkout.mockImplementationOnce(() => {
      court.github.failGraphql('RATE_LIMITED');
      return Promise.resolve(court.clonePath);
    });
    const id = await court.createCase();
    const run = court.orchestrator.run(id);
    await expect(run).rejects.toThrow(RetryableError);
    await expect(run).rejects.toThrow('list comment threads');
    await expect(court.docket.load(id)).resolves.toMatchObject({ events: [] });

    await runToVerdict(id);

    expect(promptOf('claims')).toContain('Main.');
  });

  it('asks no role when the case is superseded while GitHub is read', async () => {
    court.github.mainThread.push(comment(1, 'ann', 'Main.'));
    const id = await court.createCase();
    // The permission check of the reading is the first such request; `close` removes the hook.
    beforeEachPost(() =>
      court.prisma.case.update({ where: { id }, data: { status: 'SUPERSEDED' } })
    );

    await court.orchestrator.run(id);

    expect(tasks()).toStrictEqual([]);
  });
});
