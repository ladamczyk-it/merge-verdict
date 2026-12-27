import { finalReviewText, followUpText } from './comments.js';

const councilCase = { id: 12, repo: 'acme/shop', prNumber: 7 };
const reason = 'The check is still not there.';

describe('followUpText', () => {
  it.each([
    ['FIXED', 'FIXED'],
    ['NOT_FIXED', 'NOT FIXED'],
    ['CANT_TELL', "CAN'T TELL"],
    ['DUPLICATE', 'DUPLICATE'],
  ] as const)('writes a %s answer as the prosecutor', (status, words) => {
    const body = followUpText(councilCase, { code: 'C2', status, reason });

    expect(body).toBe(`🔍 Prosecutor\n\n**C2: ${words}** (Case 12)\n\n${reason}`);
  });

  it('links the comment of the older claim for a DUPLICATE', () => {
    const body = followUpText(
      councilCase,
      { code: 'C2', status: 'DUPLICATE', reason },
      { code: 'C1', githubRootCommentId: 345n }
    );

    expect(body).toContain('[C1](https://github.com/acme/shop/pull/7#discussion_r345)');
  });
});

type ReviewClaim = Parameters<typeof finalReviewText>[1]['claims'][number];

const claim = (code: string, fields: Partial<ReviewClaim>): ReviewClaim => ({
  code,
  status: 'DISMISSED',
  severity: 'WARNING',
  proposedSeverity: null,
  githubRootCommentId: null,
  followUpStatus: null,
  isFixOnly: false,
  ...fields,
});

/** The bullets of the final review, without the one that says how it was decided. */
const bullets = (...claims: ReviewClaim[]) =>
  finalReviewText(councilCase, {
    event: 'APPROVE',
    verdictSource: 'CONSENSUS',
    claims,
    scope: {
      coverage: { full: 2, partial: 0, ignored: 0, too_large: 0, binary: 0 },
      ignoredFiles: [],
      droppedSeverities: [],
    },
    summary: 'Done.',
  })
    .split('\n')
    .filter((line) => line.startsWith('- '))
    .slice(1);

describe('finalReviewText with old claims', () => {
  it('counts the fixed claims and links the thread of each', () => {
    const lines = bullets(
      claim('C1', { followUpStatus: 'FIXED', githubRootCommentId: 345n }),
      claim('C2', { followUpStatus: 'FIXED', severity: 'BLOCKER', githubRootCommentId: 346n })
    );

    expect(lines).toStrictEqual([
      '- Fixed: 2 ([C1 WARNING](https://github.com/acme/shop/pull/7#discussion_r345), [C2 BLOCKER](https://github.com/acme/shop/pull/7#discussion_r346))',
    ]);
  });

  it('counts a dropped claim that was disputed only on the fix as fixed, not as dropped', () => {
    const lines = bullets(claim('C1', { status: 'OVERRULED', isFixOnly: true }));

    expect(lines).toStrictEqual(['- Fixed: 1 (C1 WARNING)']);
  });

  it('counts a duplicate on its own line, not as dropped', () => {
    const lines = bullets(claim('C2', { followUpStatus: 'DUPLICATE', githubRootCommentId: 346n }));

    expect(lines).toStrictEqual(['- Duplicate threads resolved: 1']);
  });

  it('does not count a duplicate that was disputed only on the fix as fixed', () => {
    const lines = bullets(claim('C2', { followUpStatus: 'DUPLICATE', isFixOnly: true }));

    expect(lines).toStrictEqual(['- Duplicate threads resolved: 1']);
  });
});

describe('finalReviewText over an incremental diff without new code', () => {
  it('does not say that no file could be reviewed', () => {
    const body = finalReviewText(councilCase, {
      event: 'APPROVE',
      verdictSource: 'CONSENSUS',
      claims: [],
      scope: {
        coverage: { full: 0, partial: 0, ignored: 0, too_large: 0, binary: 0 },
        ignoredFiles: [],
        droppedSeverities: [],
        isIncremental: true,
      },
      summary: 'Done.',
    });

    expect(body).not.toContain('No file could be reviewed');
  });
});
