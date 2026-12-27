import { RetryableError } from '#src/common/retryable-error.js';
import { parseDiff } from '#src/git/diff-lines.js';

import {
  checkAnsweredCodes,
  checkClaimFiles,
  checkClaimLines,
  checkClaimSources,
  checkFollowUps,
  checkProposedSeverity,
} from './check-answer.js';

import type { CommentSource } from './comment-budget.js';

describe('checkAnsweredCodes', () => {
  it.each([
    ['a missing', ['C1']],
    ['an extra', ['C1', 'C2', 'C3']],
    ['a repeated', ['C1', 'C2', 'C2']],
    ['a repeated code in place of a missing', ['C1', 'C1']],
  ])('throws for %s code', (_problem, answered) => {
    expect(() => checkAnsweredCodes(['C1', 'C2'], answered)).toThrow(RetryableError);
  });

  it('passes the same codes in another order', () => {
    expect(() => checkAnsweredCodes(['C1', 'C2'], ['C2', 'C1'])).not.toThrow();
  });
});

const diffText = [
  'diff --git a/src/a.ts b/src/a.ts',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -1 +1 @@',
  '-old',
  "+import './package-lock.json';",
  '',
].join('\n');

const wholeFiles = parseDiff(diffText);

describe('checkClaimFiles', () => {
  it('passes a claim on a file in the diff text', () => {
    expect(() => checkClaimFiles([{ file: 'src/a.ts' }], diffText, wholeFiles)).not.toThrow();
  });

  // The facts list ignored files such as a lockfile, but the diff text has no section for them.
  it.each(['src/b.ts', 'package-lock.json'])('throws for a claim on %s', (file) => {
    expect(() => checkClaimFiles([{ file: 'src/a.ts' }, { file }], diffText, wholeFiles)).toThrow(
      RetryableError
    );
  });

  // The last push put the file back as the base has it.
  it("throws for a file that is in the prompt's diff but not in the whole one", () => {
    const whole = new Map([['src/b.ts', []]]);

    expect(() => checkClaimFiles([{ file: 'src/a.ts' }], diffText, whole)).toThrow(RetryableError);
  });

  it('throws for a file that is only in the whole diff', () => {
    const whole = new Map([...wholeFiles, ['src/b.ts', []]]);

    expect(() => checkClaimFiles([{ file: 'src/b.ts' }], diffText, whole)).toThrow(RetryableError);
  });
});

describe('checkClaimSources', () => {
  const sources = new Map<string, CommentSource>([
    ['R1', { kind: 'main', url: 'https://example.test/1' }],
    ['R2', { kind: 'main', url: 'https://example.test/2' }],
    ['R3', { kind: 'review', url: 'https://example.test/3' }],
  ]);

  it('throws for the unknown ref R9', () => {
    const claims = [{ file: 'src/a.ts', sourceComment: 'R9' }];

    expect(() => checkClaimSources(claims, sources, wholeFiles)).toThrow(RetryableError);
  });

  it('passes a claim without a source beside one with the known ref R1', () => {
    const claims = [{ file: 'src/a.ts' }, { file: 'src/a.ts', sourceComment: 'R1' }];

    expect(() => checkClaimSources(claims, sources, wholeFiles)).not.toThrow();
  });

  it('accepts claims from two main comments', () => {
    const claims = [
      { file: 'src/a.ts', sourceComment: 'R1' },
      { file: 'src/a.ts', sourceComment: 'R2' },
    ];

    expect(() => checkClaimSources(claims, sources, wholeFiles)).not.toThrow();
  });

  it.each(['R1', 'R3'])('refuses a claim from %s on a file outside the whole diff', (ref) => {
    const claims = [{ file: 'src/b.ts', sourceComment: ref }];

    expect(() => checkClaimSources(claims, sources, wholeFiles)).toThrow(RetryableError);
  });

  it('accepts a claim from a review comment on a file in the whole diff', () => {
    const claims = [{ file: 'src/a.ts', sourceComment: 'R3' }];

    expect(() => checkClaimSources(claims, sources, wholeFiles)).not.toThrow();
  });
});

describe('checkClaimSources on a claim from a thread', () => {
  const thread = (threadId: string): CommentSource => ({
    kind: 'thread',
    threadId,
    rootCommentId: 1n,
    path: 'src/gone.ts',
    isCouncilThread: false,
  });
  const sources = new Map([
    ['R1', thread('T1')],
    ['R2', thread('T1')],
    ['R3', thread('T2')],
  ]);

  it("accepts the thread's own path when the whole diff no longer has it", () => {
    const claims = [{ file: 'src/gone.ts', sourceComment: 'R1' }];

    expect(() => checkClaimSources(claims, sources, wholeFiles)).not.toThrow();
  });

  it('refuses another file outside the whole diff', () => {
    const claims = [{ file: 'src/b.ts', sourceComment: 'R1' }];

    expect(() => checkClaimSources(claims, sources, wholeFiles)).toThrow(RetryableError);
  });

  it('accepts another file that is in the whole diff', () => {
    const claims = [{ file: 'src/a.ts', sourceComment: 'R1' }];

    expect(() => checkClaimSources(claims, sources, wholeFiles)).not.toThrow();
  });

  it('refuses two claims from two comments of one thread', () => {
    const claims = [
      { file: 'src/a.ts', sourceComment: 'R1' },
      { file: 'src/a.ts', sourceComment: 'R2' },
    ];

    expect(() => checkClaimSources(claims, sources, wholeFiles)).toThrow(RetryableError);
  });

  it('accepts claims from two threads', () => {
    const claims = [
      { file: 'src/a.ts', sourceComment: 'R1' },
      { file: 'src/a.ts', sourceComment: 'R3' },
    ];

    expect(() => checkClaimSources(claims, sources, wholeFiles)).not.toThrow();
  });
});

describe('checkClaimLines', () => {
  it.each([
    ['endLine without startLine', { endLine: 3 }],
    ['endLine before startLine', { startLine: 4, endLine: 3 }],
  ])('throws for %s', (_problem, lines) => {
    expect(() => checkClaimLines([{}, lines])).toThrow(RetryableError);
  });

  it.each([
    ['only startLine', { startLine: 3 }],
    ['equal lines', { startLine: 3, endLine: 3 }],
    ['no lines', {}],
  ])('passes %s', (_case, lines) => {
    expect(() => checkClaimLines([lines])).not.toThrow();
  });
});

describe('checkProposedSeverity', () => {
  it.each([
    ['equal to the claim', 'WARNING', 'WARNING', ['BLOCKER']],
    ['higher than the claim', 'WARNING', 'BLOCKER', []],
    ['blocking', 'BLOCKER', 'WARNING', ['BLOCKER', 'WARNING']],
    ['BLOCKER for a NIT', 'NIT', 'BLOCKER', []],
    ['WARNING for a NIT', 'NIT', 'WARNING', []],
    ['NIT for a NIT', 'NIT', 'NIT', []],
  ])('throws for a proposal %s', (_problem, severity, proposed, blocking) => {
    expect(() => checkProposedSeverity(severity, proposed, blocking)).toThrow(RetryableError);
  });

  it('passes a lower proposal that does not block', () => {
    expect(() => checkProposedSeverity('BLOCKER', 'WARNING', ['BLOCKER'])).not.toThrow();
  });
});

const notFixed = (code: string) => ({ code, status: 'NOT_FIXED' as const });
const duplicate = (code: string, duplicateOf: string) => ({
  code,
  status: 'DUPLICATE' as const,
  duplicateOf,
});

const warnings = (...codes: string[]) => codes.map((code) => ({ code, severity: 'WARNING' }));

describe('checkFollowUps', () => {
  it.each([
    ['a missing code', [notFixed('C1')]],
    ['an extra code', [notFixed('C1'), notFixed('C2'), notFixed('C3')]],
    ['a code answered twice', [notFixed('C1'), notFixed('C2'), notFixed('C2')]],
  ])('throws for %s', (_problem, followUps) => {
    expect(() => checkFollowUps(warnings('C1', 'C2'), followUps)).toThrow(RetryableError);
  });

  it('accepts a later code as a duplicate of an earlier one', () => {
    expect(() =>
      checkFollowUps(warnings('C1', 'C2'), [notFixed('C1'), duplicate('C2', 'C1')])
    ).not.toThrow();
  });

  it('refuses an earlier code as a duplicate of a later one', () => {
    expect(() =>
      checkFollowUps(warnings('C1', 'C2'), [duplicate('C1', 'C2'), notFixed('C2')])
    ).toThrow(RetryableError);
  });

  it.each([
    ['of itself', [notFixed('C1'), duplicate('C2', 'C2'), notFixed('C3')]],
    ['of a code nobody asked about', [notFixed('C1'), duplicate('C2', 'C9'), notFixed('C3')]],
    [
      'of a claim that is itself a duplicate',
      [notFixed('C1'), duplicate('C2', 'C1'), duplicate('C3', 'C2')],
    ],
  ])('refuses a duplicate %s', (_problem, followUps) => {
    expect(() => checkFollowUps(warnings('C1', 'C2', 'C3'), followUps)).toThrow(RetryableError);
  });

  const duplicateOfFirst = (first: string, second: string) => () =>
    checkFollowUps(
      [
        { code: 'C1', severity: first },
        { code: 'C2', severity: second },
      ],
      [notFixed('C1'), duplicate('C2', 'C1')]
    );

  it.each([
    ['BLOCKER', 'NIT'],
    ['BLOCKER', 'WARNING'],
    ['WARNING', 'NIT'],
  ])('refuses a %s claim as a duplicate of an earlier %s', (second, first) => {
    expect(duplicateOfFirst(first, second)).toThrow(RetryableError);
  });

  it.each([
    ['WARNING', 'WARNING'],
    ['NIT', 'BLOCKER'],
  ])('accepts a %s claim as a duplicate of an earlier %s', (second, first) => {
    expect(duplicateOfFirst(first, second)).not.toThrow();
  });

  it('accepts no follow-ups when nothing was asked', () => {
    expect(() => checkFollowUps([], undefined)).not.toThrow();
  });
});
