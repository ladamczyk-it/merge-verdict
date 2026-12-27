import { carryClaims, unresolvedDrops } from './carried-claims.js';

import type { Claim } from '#generated/prisma/client.js';
import type { ClaimStatus } from '#generated/prisma/enums.js';

import type { LoadedCase } from './docket.service.js';

const claim = (fields: Partial<Claim> = {}): Partial<Claim> => ({
  id: 1,
  code: 'C1',
  filePath: 'src/a.ts',
  startLine: 1,
  endLine: 2,
  subjectType: 'line',
  severity: 'WARNING',
  title: 'title',
  objection: 'objection',
  status: 'CONCEDED',
  isFixOnly: false,
  isCouncilThread: true,
  sourceCommentUrl: null,
  githubThreadId: 'T1',
  githubRootCommentId: 1n,
  isThreadResolved: false,
  ...fields,
});

const caseOf = (claims: Partial<Claim>[]) => ({ claims }) as LoadedCase;

const historyOf = (summary: Partial<Claim>[] | null, ...cutOff: Partial<Claim>[][]) => ({
  lastSummary: summary && caseOf(summary),
  cutOff: cutOff.map(caseOf),
});

const fixOnlyOf = (history: ReturnType<typeof historyOf>) =>
  carryClaims(history).map(({ isFixOnly }) => isFixOnly);

describe('carryClaims', () => {
  it.each<[ClaimStatus, boolean[]]>([
    ['CONCEDED', [true]],
    ['SUSTAINED', [true]],
    ['OPEN', []],
    ['DEFENDED', []],
    ['MITIGATED', []],
    ['UPHELD', []],
    ['DISMISSED', []],
    ['OVERRULED', []],
  ])('carries a %s claim of the last summary with isFixOnly %j', (status, expected) => {
    expect(fixOnlyOf(historyOf([claim({ status })]))).toStrictEqual(expected);
  });
});

describe('carryClaims of cut-off cases', () => {
  it.each<[ClaimStatus, boolean[]]>([
    ['CONCEDED', [false]],
    ['SUSTAINED', [false]],
    ['OPEN', [false]],
    ['DEFENDED', [false]],
    ['MITIGATED', [false]],
    ['UPHELD', [false]],
    ['DISMISSED', []],
    ['OVERRULED', []],
  ])('carries a %s claim with isFixOnly %j', (status, expected) => {
    expect(fixOnlyOf(historyOf(null, [claim({ status })]))).toStrictEqual(expected);
  });
});

describe('carryClaims without GitHub ids', () => {
  it.each<[string, Partial<Claim>]>([
    ['thread id', { githubThreadId: null }],
    ['root comment id', { githubRootCommentId: null }],
  ])('does not carry a claim without a %s', (_missing, fields) => {
    expect(carryClaims(historyOf([claim(fields)]))).toStrictEqual([]);
    expect(carryClaims(historyOf(null, [claim(fields)]))).toStrictEqual([]);
  });
});

describe('carryClaims of one thread in several cases', () => {
  it.each<ClaimStatus>(['DISMISSED', 'OPEN'])(
    'carries a thread of the last summary once when a cut-off case has it %s',
    (status) => {
      const history = historyOf([claim({ status: 'CONCEDED' })], [claim({ id: 2, status })]);

      expect(fixOnlyOf(history)).toStrictEqual([true]);
    }
  );

  it('does not carry a thread the newest cut-off case dropped', () => {
    const history = historyOf(
      null,
      [claim({ status: 'OPEN' })],
      [claim({ id: 2, status: 'DISMISSED' })]
    );

    expect(carryClaims(history)).toStrictEqual([]);
  });
});

describe('carryClaims codes', () => {
  it('numbers the last summary first, then cut-off threads by first appearance', () => {
    const row = (id: number, thread: string, title: string): Partial<Claim> =>
      claim({ id, code: `C${10 - id}`, title, githubThreadId: thread });
    const history = historyOf(
      [row(1, 'S1', 'first settled'), row(2, 'S2', 'second settled')],
      [row(3, 'A', 'older thread, old row'), row(4, 'B', 'newer thread')],
      [row(5, 'A', 'older thread, newest row')]
    );

    expect(carryClaims(history).map(({ code, title }) => [code, title])).toStrictEqual([
      ['C1', 'first settled'],
      ['C2', 'second settled'],
      ['C3', 'older thread, newest row'],
      ['C4', 'newer thread'],
    ]);
  });
});

describe('carryClaims fields', () => {
  it('keeps the fields of the row and nothing else of it', () => {
    const row = claim({
      severity: 'BLOCKER',
      isCouncilThread: false,
      sourceCommentUrl: 'https://github.com/o/r/pull/1#issuecomment-2',
    });

    expect(carryClaims(historyOf([row]))).toStrictEqual([
      {
        code: 'C1',
        filePath: 'src/a.ts',
        startLine: 1,
        endLine: 2,
        subjectType: 'line',
        severity: 'BLOCKER',
        title: 'title',
        objection: 'objection',
        isFixOnly: true,
        isCouncilThread: false,
        sourceCommentUrl: 'https://github.com/o/r/pull/1#issuecomment-2',
        githubThreadId: 'T1',
        githubRootCommentId: 1n,
      },
    ]);
  });
});

describe('unresolvedDrops', () => {
  it('returns the dropped claims of cut-off cases whose council threads are unresolved', () => {
    const history = historyOf(
      null,
      [claim({ id: 7, status: 'DISMISSED', githubThreadId: 'A' })],
      [claim({ id: 8, status: 'OVERRULED', githubThreadId: 'B' })]
    );

    expect(unresolvedDrops(history)).toStrictEqual([
      { claimId: 7, threadId: 'A' },
      { claimId: 8, threadId: 'B' },
    ]);
  });

  it.each<[string, Partial<Claim>]>([
    ['already resolved', { isThreadResolved: true }],
    ["in somebody else's thread", { isCouncilThread: false }],
    ['without a thread', { githubThreadId: null }],
    ['conceded', { status: 'CONCEDED', githubRootCommentId: null }],
  ])('leaves out a claim %s', (_reason, fields) => {
    const history = historyOf(null, [claim({ status: 'DISMISSED', ...fields })]);

    expect(unresolvedDrops(history)).toStrictEqual([]);
  });

  it('leaves out a dropped claim of the last summary', () => {
    expect(unresolvedDrops(historyOf([claim({ status: 'DISMISSED' })]))).toStrictEqual([]);
  });
});

describe('unresolvedDrops of a carried thread', () => {
  it('leaves out a dropped cut-off claim whose thread is carried', () => {
    const history = historyOf(
      [claim({ status: 'CONCEDED' })],
      [claim({ id: 2, status: 'DISMISSED' })]
    );

    expect(unresolvedDrops(history)).toStrictEqual([]);
  });
});
