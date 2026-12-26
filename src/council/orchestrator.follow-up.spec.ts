import { RetryableError } from '#src/common/retryable-error.js';

import {
  claim,
  claimsAnswer,
  defense,
  facts,
  fakeCouncil,
  verdict,
} from '../../test/helpers/fakeCouncil.js';

import type { CaseStatus, ClaimStatus } from '#generated/prisma/enums.js';

let council: Awaited<ReturnType<typeof fakeCouncil>>;

beforeEach(async () => {
  council = await fakeCouncil();
});

afterEach(async () => {
  await council.close();
});

const tasks = () => council.calls.map(({ task }) => task);

const threadOf = (code: string) => ({
  githubThreadId: `old-${code}`,
  rootCommentId: code.slice(1),
});

/** An earlier case whose claims were all posted, each in a thread GitHub still has. */
const earlierCase = async (
  status: CaseStatus,
  ...claims: [code: string, status: ClaimStatus, severity?: string][]
) => {
  const rows = claims.map(([code, claimStatus, severity = 'WARNING']) => {
    const { githubThreadId, rootCommentId } = threadOf(code);
    council.github.threads.push({
      id: githubThreadId,
      comments: [{ fullDatabaseId: rootCommentId, body: code, viewerDidAuthor: true }],
    });

    return {
      code,
      status: claimStatus,
      severity,
      filePath: 'src/a.ts',
      startLine: 3,
      endLine: 4,
      subjectType: 'line',
      title: `Old ${code}`,
      objection: `Old ${code} is wrong.`,
      githubThreadId,
      githubRootCommentId: BigInt(rootCommentId),
    };
  });
  const scope = { coverage: facts.coverage, ignoredFiles: [], droppedSeverities: [] };

  return council.createCase({
    status,
    claims: { create: rows },
    events: { create: { turn: 1, role: 'PROSECUTOR', payload: { claims: [], scope } } },
  });
};

const answerOld = (followUps: [code: string, status: string][], ...claims: object[]) => ({
  followUps: followUps.map(([code, status]) => ({ code, status, reason: `${code}: ${status}.` })),
  ...claimsAnswer(...claims),
});

const savedClaims = async (id: number) => (await council.docket.load(id))?.claims;

/** Runs until a role after the prosecutor is asked; no answer is queued for it. */
const runTurnOne = async (id: number, answer: object) => {
  council.answers.push(answer);
  await expect(council.orchestrator.run(id)).rejects.toThrow('no answer queued');
};

describe('turn 1 with old claims', () => {
  it('names the old claim to the prosecutor and saves a FIXED one as dismissed', async () => {
    await earlierCase('RESOLVED_CHANGES_REQUESTED', ['C1', 'CONCEDED']);
    const id = await council.createCase();

    await runTurnOne(id, answerOld([['C1', 'FIXED']]));

    expect(council.calls[0].prompt).toContain('old claims in followUps: C1\n');
    await expect(savedClaims(id)).resolves.toMatchObject([
      {
        code: 'C1',
        status: 'DISMISSED',
        followUpStatus: 'FIXED',
        githubThreadId: 'old-C1',
        githubRootCommentId: 1n,
        isExistingThread: true,
        isFixOnly: true,
        startLine: 3,
        endLine: 4,
        subjectType: 'line',
      },
    ]);
  });

  it.each(['NOT_FIXED', 'CANT_TELL'])(
    'keeps a %s claim open and asks the attorney',
    async (answer) => {
      await earlierCase('RESOLVED_CHANGES_REQUESTED', ['C1', 'CONCEDED']);
      const id = await council.createCase();

      await runTurnOne(id, answerOld([['C1', answer]]));

      expect(tasks()).toStrictEqual(['claims', 'defense']);
      await expect(savedClaims(id)).resolves.toMatchObject([
        { code: 'C1', status: 'OPEN', followUpStatus: answer },
      ]);
    }
  );

  it('asks the judge and approves when every old claim is fixed and none is new', async () => {
    await earlierCase('RESOLVED_CHANGES_REQUESTED', ['C1', 'CONCEDED'], ['C2', 'SUSTAINED']);
    const id = await council.createCase();
    council.answers.push(
      answerOld([
        ['C1', 'FIXED'],
        ['C2', 'FIXED'],
      ]),
      verdict('All fixed.')
    );

    await council.orchestrator.run(id);

    expect(tasks()).toStrictEqual(['claims', 'verdict']);
    await expect(council.docket.load(id)).resolves.toMatchObject({ status: 'RESOLVED_APPROVED' });
    await expect(savedClaims(id)).resolves.toMatchObject([
      { code: 'C1', status: 'DISMISSED', followUpStatus: 'FIXED' },
      { code: 'C2', status: 'DISMISSED', followUpStatus: 'FIXED' },
    ]);
  });

  it('limits only the new claims to 20 and numbers them after the old ones', async () => {
    await earlierCase('RESOLVED_CHANGES_REQUESTED', ['C1', 'CONCEDED'], ['C2', 'CONCEDED']);
    const id = await council.createCase();
    const newClaims = Array.from({ length: 21 }, (_, index) => claim(`New ${index + 1}`));

    await runTurnOne(
      id,
      answerOld(
        [
          ['C1', 'NOT_FIXED'],
          ['C2', 'NOT_FIXED'],
        ],
        ...newClaims
      )
    );

    const saved = await council.docket.load(id);
    expect(saved?.claims.map(({ code }) => code)).toStrictEqual(
      Array.from({ length: 22 }, (_, index) => `C${index + 1}`)
    );
    expect(saved?.claims.slice(2).map(({ title }) => title)).toStrictEqual(
      newClaims.slice(0, 20).map(({ title }) => title)
    );
    expect(saved?.events[0].payload).toMatchObject({
      scope: { droppedSeverities: ['WARNING'] },
    });
  });

  it('rejects an answer that skips an old claim and saves no turn', async () => {
    await earlierCase('RESOLVED_CHANGES_REQUESTED', ['C1', 'CONCEDED'], ['C2', 'CONCEDED']);
    const id = await council.createCase();
    council.answers.push(answerOld([['C1', 'FIXED']]));

    await expect(council.orchestrator.run(id)).rejects.toThrow(RetryableError);

    await expect(council.docket.load(id)).resolves.toMatchObject({
      currentTurn: 0,
      claims: [],
      events: [],
    });
  });

  it('ends with changes requested when an old blocker is conceded again', async () => {
    await earlierCase('RESOLVED_CHANGES_REQUESTED', ['C1', 'CONCEDED', 'BLOCKER']);
    const id = await council.createCase();
    council.answers.push(
      answerOld([['C1', 'NOT_FIXED']]),
      defense(['C1', 'CONCEDED']),
      verdict('Still broken.')
    );

    await council.orchestrator.run(id);

    await expect(council.docket.load(id)).resolves.toMatchObject({
      status: 'RESOLVED_CHANGES_REQUESTED',
    });
  });

  it('drops a claim on the retry when its old row was dismissed in between', async () => {
    const earlierId = await earlierCase('SUPERSEDED', ['C1', 'OPEN']);
    const id = await council.createCase();
    council.answers.push(new Error('the CLI failed'));
    await expect(council.orchestrator.run(id)).rejects.toThrow('the CLI failed');
    await council.prisma.claim.updateMany({
      where: { caseId: earlierId },
      data: { status: 'DISMISSED' },
    });

    await runTurnOne(id, claimsAnswer());

    expect(council.calls[0].prompt).toContain('Old C1');
    expect(council.calls[1].task).toBe('claims');
    expect(council.calls[1].prompt).not.toContain('Old C1');
  });
});

describe('turn 1 on an empty diff', () => {
  beforeEach(() => {
    council.git.diff.mockResolvedValue({ text: '', facts, files: new Map() });
  });

  it('is opened by the prosecutor when there is an old claim', async () => {
    await earlierCase('RESOLVED_CHANGES_REQUESTED', ['C1', 'CONCEDED']);
    const id = await council.createCase();

    await runTurnOne(id, answerOld([['C1', 'NOT_FIXED']]));

    expect(tasks()[0]).toBe('claims');
  });

  it('is opened by the judge when an earlier case left no old claim', async () => {
    await earlierCase('RESOLVED_APPROVED', ['C1', 'DISMISSED']);
    const id = await council.createCase();
    council.answers.push(verdict('Nothing to review.'));

    await council.orchestrator.run(id);

    expect(tasks()).toStrictEqual(['verdict']);
  });
});

describe('MITIGATED for an old claim', () => {
  /** The attorney lowers the old claim after the prosecutor finds it unfixed. */
  const mitigate = async (earlier: CaseStatus, status: ClaimStatus) => {
    await earlierCase(earlier, ['C1', status]);
    const id = await council.createCase();
    council.answers.push(
      answerOld([['C1', 'NOT_FIXED']]),
      defense(['C1', 'MITIGATED', { proposedSeverity: 'NIT' }])
    );

    return { id, run: council.orchestrator.run(id) };
  };

  it('is refused when the claim is disputed only on whether it is fixed', async () => {
    const { id, run } = await mitigate('RESOLVED_CHANGES_REQUESTED', 'CONCEDED');

    await expect(run).rejects.toThrow(RetryableError);
    await expect(council.docket.load(id)).resolves.toMatchObject({
      currentTurn: 1,
      claims: [{ status: 'OPEN' }],
    });
  });

  it('is accepted for a claim carried from a cut-off case', async () => {
    const { id, run } = await mitigate('SUPERSEDED', 'CONCEDED');

    await expect(run).rejects.toThrow('no answer queued');
    await expect(savedClaims(id)).resolves.toMatchObject([{ status: 'MITIGATED' }]);
  });
});
