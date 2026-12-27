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
  fakeCouncil,
  fillers,
  followUpDiffText,
  fromComment,
  verdict,
} from '../../test/helpers/fakeCouncil.js';

import type { FakeComment, FakeThread } from '../../test/helpers/fakeGitHub.js';

let council: Awaited<ReturnType<typeof fakeCouncil>>;

beforeEach(async () => {
  council = await fakeCouncil();
});

afterEach(async () => {
  await council.close();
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

/** A first case that ends with the judge's verdict. */
const runToVerdict = async (id: number) => {
  council.answers.push(claimsAnswer(), verdict('Done.'));
  await council.orchestrator.run(id);
};

const promptOf = (task: string) => council.calls.findLast((call) => call.task === task)!.prompt;

describe('turn 1 with comments', () => {
  it('shows the prosecutor the comments of writers and bots only', async () => {
    council.github.permissions = { reader: 'read' };
    council.github.mainThread.push(
      comment(1, 'ann', 'Writer remark.'),
      comment(2, 'linter', 'Bot remark.', bot),
      comment(3, 'reader', 'Outsider remark.')
    );

    await runToVerdict(await council.createCase());

    expect(promptOf('claims')).toContain('Writer remark.');
    expect(promptOf('claims')).toContain('Bot remark.');
    expect(promptOf('claims')).not.toContain('Outsider remark.');
  });

  it('shows the next case only what was written after the last summary read', async () => {
    council.github.mainThread.push(comment(1, 'ann', 'Read before.'));
    await runToVerdict(await council.createCase());
    council.github.mainThread.push(comment(2, 'ann', 'Written since.'));

    await runToVerdict(await council.createCase());

    expect(promptOf('claims')).toContain('Written since.');
    expect(promptOf('claims')).not.toContain('Read before.');
  });

  it('shows again what only a superseded case read', async () => {
    council.github.mainThread.push(comment(1, 'ann', 'Read by a cut-off case.'));
    const superseded = await council.createCase();
    council.answers.push(claimsAnswer());
    await expect(council.orchestrator.run(superseded)).rejects.toThrow('no answer queued');
    await council.prisma.case.update({
      where: { id: superseded },
      data: { status: 'SUPERSEDED' },
    });

    await runToVerdict(await council.createCase());

    expect(promptOf('claims')).toContain('Read by a cut-off case.');
  });
});

/** An earlier case that conceded C1, then these replies in its thread. */
const concededCaseWithReplies = async (...replies: FakeComment[]) => {
  await addEarlierCase(council, 'RESOLVED_CHANGES_REQUESTED', ['C1', 'CONCEDED']);
  council.github.threads[0].comments.push(...replies);

  return council.createCase();
};

/** Runs until turn 3, for which no answer is queued. */
const runTwoTurns = async (id: number, attorneyStatus: string, fields?: object) => {
  council.answers.push(answerOld([['C1', 'NOT_FIXED']]), defense(['C1', attorneyStatus, fields]));
  await expect(council.orchestrator.run(id)).rejects.toThrow('no answer queued');
};

const savedClaims = async (id: number) => (await council.docket.load(id))?.claims;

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

    expect(council.calls[0].prompt).toContain('Lint says no.');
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
    await council.prisma.caseEvent.updateMany({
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

    expect(council.calls[0].prompt).not.toContain('I disagree.');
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
  council.answers.push(claimsAnswer(...claims));
  await expect(council.orchestrator.run(id)).rejects.toThrow('no answer queued');
};

const opened = {
  isExistingThread: false,
  isCouncilThread: true,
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
      () => council.github.mainThread.push(comment(1, 'ann', 'Main.')),
      'R1',
      { ...opened, sourceCommentUrl: `${pullRequestPage}#issuecomment-1` },
    ],
    [
      'a review',
      () => council.github.reviews.push(review(2, 'ann', 'Review.')),
      'R1',
      { ...opened, sourceCommentUrl: `${pullRequestPage}#pullrequestreview-2` },
    ],
    [
      'a thread somebody else started',
      () => council.github.threads.push(thread(comment(500, 'ann', 'Theirs.'))),
      'R1',
      {
        ...inThread,
        isCouncilThread: false,
        githubThreadId: 'thread-500',
        githubRootCommentId: 500n,
      },
    ],
    [
      'a council thread dropped earlier',
      () =>
        council.github.threads.push(
          thread(
            comment(600, 'council', 'Ours.', { viewerDidAuthor: true }),
            'src/a.ts',
            comment(601, 'ann', 'Still broken.')
          )
        ),
      'R1',
      {
        ...inThread,
        isCouncilThread: true,
        githubThreadId: 'thread-600',
        githubRootCommentId: 600n,
      },
    ],
  ])('saves the claim from %s', async (_source, write, sourceComment, saved) => {
    write();
    const id = await council.createCase();

    await runClaims(id, claim('Fault', { sourceComment }));

    await expect(savedClaims(id)).resolves.toMatchObject([{ code: 'C1', ...saved }]);
  });
});

const emptyDiff = { text: '', facts, files: new Map() };
const tasks = () => council.calls.map(({ task }) => task);

const turnOnePayload = async (id: number) => (await council.docket.load(id))?.events[0].payload;

describe('who opens on an empty diff', () => {
  it('is the prosecutor when a comment is chosen', async () => {
    council.git.diff.mockResolvedValue(emptyDiff);
    council.github.mainThread.push(comment(1, 'ann', 'Main.'));

    await runToVerdict(await council.createCase());

    expect(tasks()).toStrictEqual(['claims', 'verdict']);
  });

  it('is the judge otherwise, who saves the keys the last case had', async () => {
    council.github.permissions = { reader: 'read' };
    council.github.mainThread.push(comment(1, 'ann', 'Read before.'));
    await runToVerdict(await council.createCase());
    council.github.mainThread.push(comment(2, 'reader', 'Outsider remark.'));
    council.git.diffFollowUp.mockResolvedValue({ ...emptyDiff, isIncremental: true });
    const id = await council.createCase();
    council.answers.push(verdict('Nothing new.'));

    await council.orchestrator.run(id);

    expect(tasks()).toStrictEqual(['claims', 'verdict', 'verdict']);
    await expect(turnOnePayload(id)).resolves.toMatchObject({
      readComments: { 'main:1': writtenAt },
    });
  });
});

describe('the replies of turn 1 in later turns', () => {
  it('keep their first text, under the new claim code', async () => {
    council.config.max_turns = 3;
    // Carried as C1, so only the new code finds the reply.
    await addEarlierCase(council, 'RESOLVED_CHANGES_REQUESTED', ['C3', 'CONCEDED']);
    const reply = comment(50, 'ann', 'Old words.');
    council.github.threads[0].comments.push(reply);
    const id = await council.createCase();
    council.answers.push(answerOld([['C1', 'NOT_FIXED']]));
    await expect(council.orchestrator.run(id)).rejects.toThrow('no answer queued');
    Object.assign(reply, { body: 'New words.', updatedAt: '2026-01-02T00:00:00Z' });
    council.calls.length = 0;
    council.answers.push(
      defense(['C1', 'DEFENDED']),
      evaluation(['C1', 'UPHELD']),
      verdict('Still there.', ['C1', 'SUSTAINED'])
    );

    await council.orchestrator.run(id);

    expect(tasks()).toStrictEqual(['defense', 'evaluation', 'verdict']);

    for (const { prompt } of council.calls) {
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
      () => council.github.threads.push(threadOfTwo()),
      0,
    ],
    [
      'two main comments and a claim from the first',
      () =>
        council.github.mainThread.push(
          comment(1, 'ann', 'First.'),
          comment(2, 'ann', 'Second.', later)
        ),
      1,
    ],
  ])('counts those not taken up: %s', async (_case, write, commentsNotTakenUp) => {
    write();
    const id = await council.createCase();

    await runClaims(id, fromComment('R1'));

    await expect(savedScope(id)).resolves.toMatchObject({ commentsNotTakenUp });
  });

  it('counts the comment of a claim cut by the limit of 20', async () => {
    council.github.mainThread.push(comment(1, 'ann', 'Main.'));
    const id = await council.createCase();

    await runClaims(id, ...fillers(20), fromComment('R1', { severity: 'NIT' }));

    await expect(savedScope(id)).resolves.toMatchObject({ commentsNotTakenUp: 1 });
  });

  it.each([
    ['the prosecutor', diffText, claimsAnswer()],
    ['the judge', '', verdict('Nothing to rule on.')],
  ])('saves how many were left out for size when %s opens', async (_opener, text, answer) => {
    council.git.diff.mockResolvedValue({ text, facts, files: parseDiff(text) });

    // One suggestion this long is more than the whole budget of 60 000 bytes.
    const huge = `\`\`\`suggestion\n${'\u{1F600}\n'.repeat(3300)}\`\`\``;
    council.github.threads.push(thread(comment(500, 'ann', Array(5).fill(huge).join('\n'))));
    const id = await council.createCase();
    // The prosecutor raised no claim, so the judge is next either way.
    council.answers.push(answer, verdict('Done.'));

    await council.orchestrator.run(id);

    await expect(savedScope(id)).resolves.toMatchObject({ commentsLeftOut: 1 });
  });
});

describe('what a claim from a comment may name', () => {
  it.each([
    ['an unknown ref', [fromComment('R9')]],
    ['one thread twice', [fromComment('R1'), fromComment('R2')]],
  ])('refuses %s', async (_case, claims) => {
    council.github.threads.push(threadOfTwo());
    const id = await council.createCase();
    council.answers.push(claimsAnswer(...claims));

    await expect(council.orchestrator.run(id)).rejects.toThrow(RetryableError);

    await expect(council.docket.load(id)).resolves.toMatchObject({ claims: [], events: [] });
  });

  it('takes one thread twice when the limit of 20 cuts the second claim', async () => {
    council.github.threads.push(threadOfTwo());
    const id = await council.createCase();

    await runClaims(id, ...fillers(19), fromComment('R1'), fromComment('R2', { severity: 'NIT' }));

    await expect(savedClaims(id)).resolves.toHaveLength(20);
  });

  it("takes a thread claim on the thread's own path, outside the diff", async () => {
    council.github.threads.push(thread(comment(500, 'ann', 'Theirs.'), 'src/old.ts'));
    const id = await council.createCase();

    await runClaims(id, fromComment('R1', { file: 'src/old.ts' }));

    await expect(savedClaims(id)).resolves.toMatchObject([{ filePath: 'src/old.ts' }]);
  });

  it('takes a claim on a file that only the whole diff has, on an incremental run', async () => {
    await runToVerdict(await council.createCase());
    council.github.mainThread.push(comment(1, 'ann', 'Main.'));
    const whole = diffText + diffText.replaceAll('src/a.ts', 'src/b.ts');
    council.git.diffFollowUp.mockResolvedValue({
      text: followUpDiffText,
      facts,
      files: parseDiff(whole),
      isIncremental: true,
    });
    const id = await council.createCase();

    await runClaims(id, fromComment('R1', { file: 'src/b.ts' }));

    await expect(savedClaims(id)).resolves.toMatchObject([{ filePath: 'src/b.ts' }]);
  });
});

describe('reading the comments', () => {
  it('rejects with no turn saved when GitHub fails, and reads again on the retry', async () => {
    council.github.mainThread.push(comment(1, 'ann', 'Main.'));
    // Queued at the checkout, so that the state query before it does not take the failure.
    council.git.checkout.mockImplementationOnce(() => {
      council.github.failGraphql('RATE_LIMITED');
      return Promise.resolve(council.clonePath);
    });
    const id = await council.createCase();
    const run = council.orchestrator.run(id);
    await expect(run).rejects.toThrow(RetryableError);
    await expect(run).rejects.toThrow('list comment threads');
    await expect(council.docket.load(id)).resolves.toMatchObject({ events: [] });

    await runToVerdict(id);

    expect(promptOf('claims')).toContain('Main.');
  });

  it('asks no role when the case is superseded while GitHub is read', async () => {
    council.github.mainThread.push(comment(1, 'ann', 'Main.'));
    const id = await council.createCase();
    // The permission check of the reading is the first such request; `close` removes the hook.
    beforeEachPost(() =>
      council.prisma.case.update({ where: { id }, data: { status: 'SUPERSEDED' } })
    );

    await council.orchestrator.run(id);

    expect(tasks()).toStrictEqual([]);
  });
});
