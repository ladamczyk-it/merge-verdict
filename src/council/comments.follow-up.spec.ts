import { claimReplyText, finalReviewText, followUpText } from './comments.js';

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

describe('claimReplyText', () => {
  it('introduces a claim from a comment as the prosecutor, its title on one line', () => {
    const body = claimReplyText(councilCase, {
      code: 'C4',
      severity: 'WARNING',
      title: 'Total is\r\n\n# never checked',
      objection: 'The total can be negative.',
    });

    expect(body).toBe(
      '🔍 Prosecutor\n\n**C4 (WARNING): Total is # never checked** (Case 12)\n\nThe total can be negative.'
    );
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
const bullets = (...claims: ReviewClaim[]) => bulletsWithScope({}, ...claims);

const bulletsWithScope = (
  scope: Partial<Parameters<typeof finalReviewText>[1]['scope']>,
  ...claims: ReviewClaim[]
) =>
  finalReviewText(councilCase, {
    event: 'APPROVE',
    verdictSource: 'CONSENSUS',
    claims,
    scope: {
      coverage: { full: 2, partial: 0, ignored: 0, too_large: 0, binary: 0 },
      ignoredFiles: [],
      droppedSeverities: [],
      ...scope,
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

const threadUrl = 'https://github.com/acme/shop/pull/7#discussion_r345';
const issueCommentUrl = 'https://github.com/acme/shop/pull/7#issuecomment-901';
const reviewUrl = 'https://github.com/acme/shop/pull/7#pullrequestreview-902';

describe('finalReviewText with claims from comments', () => {
  it('links the thread and the comment of an open claim', () => {
    const lines = bullets(
      claim('C1', {
        status: 'SUSTAINED',
        githubRootCommentId: 345n,
        sourceCommentUrl: issueCommentUrl,
      }),
      claim('C2', { status: 'SUSTAINED', githubRootCommentId: 346n, sourceCommentUrl: null })
    );

    expect(lines).toStrictEqual([
      `- Still open: 2 ([C1 WARNING](${threadUrl}), [C2 WARNING](https://github.com/acme/shop/pull/7#discussion_r346))`,
      `- From comments: [C1 WARNING](${threadUrl}) ([comment](${issueCommentUrl}))`,
    ]);
  });

  it('links the thread and the comment of a dropped claim beside an open one', () => {
    const lines = bullets(
      claim('C1', {
        status: 'SUSTAINED',
        githubRootCommentId: 345n,
        sourceCommentUrl: issueCommentUrl,
      }),
      claim('C2', { githubRootCommentId: 346n, sourceCommentUrl: reviewUrl })
    );

    expect(lines).toStrictEqual([
      `- Still open: 1 ([C1 WARNING](${threadUrl}))`,
      '- Dropped: 1',
      `- From comments: [C1 WARNING](${threadUrl}) ([comment](${issueCommentUrl})), [C2 WARNING](https://github.com/acme/shop/pull/7#discussion_r346) ([comment](${reviewUrl}))`,
    ]);
  });

  it('links only the comment of a claim without a thread', () => {
    const lines = bullets(claim('C1', { sourceCommentUrl: reviewUrl }));

    expect(lines).toStrictEqual([
      '- Dropped: 1',
      `- From comments: C1 WARNING ([comment](${reviewUrl}))`,
    ]);
  });
});

describe('finalReviewText about the other comments', () => {
  it('counts the comments not taken up', () => {
    expect(bulletsWithScope({ commentsNotTakenUp: 4 })).toStrictEqual([
      '- Comments not taken up: 4',
    ]);
  });

  it('counts the comments left out for size', () => {
    expect(bulletsWithScope({ commentsLeftOut: 2 })).toStrictEqual([
      '- Comments left out for size: 2',
    ]);
  });
});

describe('finalReviewText without other comments to report', () => {
  it.each([{}, { commentsNotTakenUp: 0, commentsLeftOut: 0 }])('prints no line for %o', (scope) => {
    expect(bulletsWithScope(scope)).toStrictEqual([]);
  });
});
