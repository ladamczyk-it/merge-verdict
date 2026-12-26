import { followUpText } from './comments.js';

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
