import { RetryableError } from '#src/common/retryable-error.js';
import { parseDiff } from '#src/git/diff-lines.js';

import {
  claim,
  claimsAnswer,
  defense,
  diffText,
  evaluation,
  facts,
  fakeCouncil,
  followUpDiffText,
  verdict,
} from '../../test/helpers/fakeCouncil.js';

import type { Prisma } from '#generated/prisma/client.js';

let council: Awaited<ReturnType<typeof fakeCouncil>>;

beforeEach(async () => {
  council = await fakeCouncil();
});

afterEach(async () => {
  await council.close();
});

const reviewedHead = 'c'.repeat(40);

/** An earlier case that ended with a review of `reviewedHead`. */
const addSummary = (
  coverage: object = {},
  data: Partial<Prisma.CaseCreateInput> = {},
  droppedSeverities: string[] = []
) => {
  const scope = {
    coverage: { ...facts.coverage, ...coverage },
    ignoredFiles: [],
    droppedSeverities,
  };

  return council.createCase({
    status: 'RESOLVED_APPROVED',
    headSha: reviewedHead,
    events: { create: { turn: 1, role: 'PROSECUTOR', payload: { claims: [], scope } } },
    ...data,
  });
};

/** A run in which the prosecutor raises nothing. */
const review = async (data: Partial<Prisma.CaseCreateInput> = {}) => {
  const id = await council.createCase(data);
  council.answers.push(claimsAnswer(), verdict('Nothing found.'));
  await council.orchestrator.run(id);

  return id;
};

const savedScope = async (id: number) => {
  const loaded = await council.docket.load(id);

  return (loaded?.events[0].payload as { scope?: object } | undefined)?.scope;
};

/** What a follow-up diff holds when nothing changed, or when the changes can't be told apart. */
const followUp = (text: string, isIncremental: boolean) => ({
  text,
  facts: text ? facts : { ...facts, files: [], coverage: noCoverage },
  files: parseDiff(diffText),
  isIncremental,
});

const noCoverage = { full: 0, partial: 0, too_large: 0, binary: 0, ignored: 0 };

describe('after a completely read case on the same base', () => {
  it('fetches its head and shows the prosecutor only what changed since', async () => {
    await addSummary({}, { baseSha: 'e'.repeat(40) }, ['WARNING']);

    const id = await review();

    expect(council.git.checkout).toHaveBeenCalledWith(
      expect.objectContaining({ previousHeadSha: reviewedHead })
    );
    expect(council.git.diffFollowUp).toHaveBeenCalledWith(
      council.clonePath,
      'b'.repeat(40),
      'a'.repeat(40),
      reviewedHead
    );
    expect(council.git.diff).not.toHaveBeenCalled();
    expect(council.calls[0].prompt).toContain(followUpDiffText);
    expect(council.calls[0].prompt).toContain('only the changes since the last summary');
    const scope = await savedScope(id);
    expect(scope).toMatchObject({ isIncremental: true });
    expect(scope).not.toHaveProperty('fullDiffReason');
  });

  it.each(['RESOLVED_CHANGES_REQUESTED', 'RESOLVED_COMMENTED'] as const)(
    'reads only the new changes when that case ended as %s',
    async (status) => {
      await addSummary({}, { status });

      await review();

      expect(council.git.diffFollowUp).toHaveBeenCalledTimes(1);
    }
  );

  it('counts an empty incremental reading that the judge opened as complete', async () => {
    const scope = {
      coverage: noCoverage,
      ignoredFiles: [],
      droppedSeverities: [],
      isIncremental: true,
    };
    await addSummary(
      {},
      { events: { create: { turn: 1, role: 'JUDGE', payload: { verdicts: [], scope } } } }
    );

    await review();

    expect(council.git.diffFollowUp).toHaveBeenCalledTimes(1);
  });

  it('saves the coverage of the new changes, not of the whole pull request', async () => {
    const coverage = { ...noCoverage, full: 3 };
    council.git.diffFollowUp.mockResolvedValue({
      ...followUp(followUpDiffText, true),
      facts: { ...facts, coverage },
    });
    await addSummary();

    const id = await review();

    await expect(savedScope(id)).resolves.toMatchObject({ coverage });
  });
});

describe('with a cut-off case after the last summary', () => {
  it("still diffs from the summary's head", async () => {
    await addSummary();
    await council.createCase({ status: 'SUPERSEDED', headSha: 'd'.repeat(40) });

    await review();

    expect(council.git.checkout).toHaveBeenCalledWith(
      expect.objectContaining({ previousHeadSha: reviewedHead })
    );
    expect(council.calls[0].prompt).toContain(followUpDiffText);
  });

  it('ignores the base branch and the reading of the cut-off case', async () => {
    await addSummary();
    await addSummary(
      { binary: 1 },
      { status: 'SUPERSEDED', headSha: 'd'.repeat(40), baseRef: 'release' }
    );

    await review();

    expect(council.git.diffFollowUp).toHaveBeenCalledWith(
      council.clonePath,
      'b'.repeat(40),
      'a'.repeat(40),
      reviewedHead
    );
  });
});

describe('the whole diff', () => {
  const expectWholeDiff = () => {
    expect(council.git.diff).toHaveBeenCalledTimes(1);
    expect(council.git.diff).toHaveBeenCalledWith(
      council.clonePath,
      'b'.repeat(40),
      'a'.repeat(40)
    );
    expect(council.git.checkout.mock.calls[0][0].previousHeadSha).toBeUndefined();
    expect(council.git.diffFollowUp).not.toHaveBeenCalled();
    expect(council.calls[0].prompt).toContain(diffText);
  };

  it('is read for a first case, with no reason saved', async () => {
    const id = await review();

    expectWholeDiff();
    await expect(savedScope(id)).resolves.not.toHaveProperty('fullDiffReason');
    await expect(savedScope(id)).resolves.not.toMatchObject({ isIncremental: true });
    expect(council.calls[0].prompt).not.toContain('since the last summary');
    expect(council.calls[0].prompt).not.toContain('whole diff is shown again');
  });

  it('is read when every earlier case was cut off, with no reason saved', async () => {
    await addSummary({}, { status: 'SUPERSEDED' });

    const id = await review();

    expectWholeDiff();
    await expect(savedScope(id)).resolves.not.toHaveProperty('fullDiffReason');
  });

  it('is read after a changed baseRef', async () => {
    await addSummary({}, { baseRef: 'main' });

    const id = await review({ baseRef: 'release' });

    expectWholeDiff();
    expect(council.calls[0].prompt).toContain('base branch changed');
    await expect(savedScope(id)).resolves.toHaveProperty('fullDiffReason', 'base_changed');
  });

  it('is read after a case with a binary file', async () => {
    await addSummary({ binary: 1 });

    const id = await review();

    expectWholeDiff();
    expect(council.calls[0].prompt).toContain('last reading was not complete');
    await expect(savedScope(id)).resolves.toHaveProperty('fullDiffReason', 'incomplete_prior');
  });

  it('gives the changed base as the reason when the last reading was incomplete too', async () => {
    await addSummary({ binary: 1 }, { baseRef: 'main' });

    const id = await review({ baseRef: 'release' });

    expectWholeDiff();
    await expect(savedScope(id)).resolves.toHaveProperty('fullDiffReason', 'base_changed');
  });

  it.each([
    ['showed a file only in part', { partial: 1 }],
    ['left out a file that is too large', { too_large: 1 }],
    ['showed no file at all', { full: 0 }],
  ])('is read after a case that %s', async (_problem, coverage) => {
    await addSummary(coverage);

    const id = await review();

    expectWholeDiff();
    await expect(savedScope(id)).resolves.toHaveProperty('fullDiffReason', 'incomplete_prior');
  });

  it('is read after a dropped claim of any severity the config blocks on', async () => {
    council.config.block_on_severities = ['BLOCKER', 'WARNING'];
    await addSummary({}, {}, ['NIT', 'WARNING']);

    const id = await review();

    expectWholeDiff();
    await expect(savedScope(id)).resolves.toHaveProperty('fullDiffReason', 'incomplete_prior');
  });

  it('has its reason saved and shown when it is empty and the judge opens', async () => {
    council.git.diff.mockResolvedValue({ text: '', facts, files: new Map() });
    await addSummary({}, { baseRef: 'main' });
    const id = await council.createCase({ baseRef: 'release' });
    council.answers.push(verdict('Nothing to review.'));

    await council.orchestrator.run(id);

    expect(council.calls.map(({ task }) => task)).toStrictEqual(['verdict']);
    expect(council.calls[0].prompt).toContain('base branch changed');
    await expect(savedScope(id)).resolves.toHaveProperty('fullDiffReason', 'base_changed');
  });

  it('is read after a case that dropped a blocking claim', async () => {
    await addSummary({}, {}, ['BLOCKER']);

    const id = await review();

    expectWholeDiff();
    await expect(savedScope(id)).resolves.toHaveProperty('fullDiffReason', 'incomplete_prior');
  });
});

describe('new changes that cannot be separated', () => {
  it('saves why the whole diff was shown', async () => {
    council.git.diffFollowUp.mockResolvedValue(followUp(diffText, false));
    await addSummary();

    const id = await review();

    expect(council.calls[0].prompt).toContain('could not be separated');
    await expect(savedScope(id)).resolves.toMatchObject({
      isIncremental: false,
      fullDiffReason: 'inseparable',
    });
  });
});

describe('an empty incremental diff with no open claim', () => {
  it('is approved without asking the prosecutor', async () => {
    council.git.diffFollowUp.mockResolvedValue(followUp('', true));
    await addSummary();
    const id = await council.createCase();
    council.answers.push(verdict('Nothing new.'));

    await council.orchestrator.run(id);

    expect(council.calls.map(({ task }) => task)).toStrictEqual(['verdict']);
    await expect(council.docket.load(id)).resolves.toMatchObject({ status: 'RESOLVED_APPROVED' });
    await expect(savedScope(id)).resolves.toMatchObject({
      isIncremental: true,
      coverage: noCoverage,
    });
  });
});

describe('a run resumed at turn 3', () => {
  const resumeAtTurn3 = async (id: number) => {
    council.answers.push(
      claimsAnswer(claim('Late', { startLine: 12 })),
      defense(['C1', 'DEFENDED']),
      new Error('stopped')
    );
    await expect(council.orchestrator.run(id)).rejects.toThrow('stopped');
    council.answers.push(evaluation(['C1', 'DISMISSED']), verdict('Settled.'));

    await council.orchestrator.run(id);
  };

  it('gives the prosecutor the incremental diff', async () => {
    await addSummary();
    const id = await council.createCase();

    await resumeAtTurn3(id);

    const [, , , resumed, ruling] = council.calls;
    expect(resumed.task).toBe('evaluation');
    expect(resumed.prompt).toContain(followUpDiffText);
    expect(resumed.prompt).toContain('only the changes since the last summary');
    expect(ruling.prompt).toContain(followUpDiffText);
    expect(ruling.prompt).toContain('only the changes since the last summary');
    expect(council.git.checkout).toHaveBeenCalledTimes(2);
    expect(council.git.checkout).toHaveBeenLastCalledWith(
      expect.objectContaining({ previousHeadSha: reviewedHead })
    );
  });

  it('tells the prosecutor and the judge again why the whole diff is shown', async () => {
    await addSummary({}, { baseRef: 'main' });
    const id = await council.createCase({ baseRef: 'release' });

    await resumeAtTurn3(id);

    const [, , , resumed, ruling] = council.calls;
    expect(resumed.task).toBe('evaluation');
    expect(resumed.prompt).toContain('base branch changed');
    expect(ruling.prompt).toContain('base branch changed');
  });
});

describe('a new claim on a file only the whole diff holds', () => {
  it('is refused', async () => {
    council.git.diffFollowUp.mockResolvedValue({
      ...followUp(followUpDiffText, true),
      files: new Map([...parseDiff(diffText), ['src/b.ts', []]]),
    });
    await addSummary();
    const id = await council.createCase();
    council.answers.push(claimsAnswer(claim('Not shown', { file: 'src/b.ts' })));

    await expect(council.orchestrator.run(id)).rejects.toThrow(RetryableError);
  });
});

describe('a new claim on a file the whole diff lacks', () => {
  it('is refused', async () => {
    council.git.diffFollowUp.mockResolvedValue({
      ...followUp(followUpDiffText, true),
      files: new Map([['src/b.ts', []]]),
    });
    await addSummary();
    const id = await council.createCase();
    council.answers.push(claimsAnswer(claim('Put back', { startLine: 12 })));

    await expect(council.orchestrator.run(id)).rejects.toThrow(RetryableError);
  });
});

describe('a new claim on a line only the whole diff holds', () => {
  it('is anchored to the line', async () => {
    await addSummary();
    const id = await council.createCase();
    council.answers.push(claimsAnswer(claim('Earlier line', { startLine: 10 })));

    await expect(council.orchestrator.run(id)).rejects.toThrow('no answer queued');

    expect(council.calls[0].prompt).not.toContain('@@ -10,5');
    await expect(council.docket.load(id)).resolves.toMatchObject({
      claims: [{ subjectType: 'line', startLine: 10, endLine: 10 }],
    });
  });
});

describe('a new claim on a line the whole diff lacks', () => {
  it('is anchored to the file', async () => {
    council.git.diffFollowUp.mockResolvedValue({
      ...followUp(followUpDiffText, true),
      files: new Map([['src/a.ts', []]]),
    });
    await addSummary();
    const id = await council.createCase();
    council.answers.push(claimsAnswer(claim('Put back', { startLine: 12 })));

    await expect(council.orchestrator.run(id)).rejects.toThrow('no answer queued');

    await expect(council.docket.load(id)).resolves.toMatchObject({
      claims: [{ subjectType: 'file' }],
    });
  });
});
