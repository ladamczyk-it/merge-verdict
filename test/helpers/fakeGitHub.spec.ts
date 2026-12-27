import { mainThreadQuery } from '#src/github/pull-request-comments.js';

import { fakeGitHub } from './fakeGitHub.js';

let github: ReturnType<typeof fakeGitHub>;

beforeEach(() => {
  github = fakeGitHub();
});

afterEach(() => {
  github.restore();
});

const graphql = (query: string) =>
  fetch('https://api.github.com/graphql', {
    method: 'POST',
    body: JSON.stringify({ query, variables: {} }),
  });

describe('the fake GraphQL API', () => {
  it('rejects a query it does not know', () => {
    expect(() => graphql('query { viewer { login } }')).toThrow('fakeGitHub has no answer for');
  });

  it('answers the state query with its pull request', async () => {
    github.pullRequest = {
      isDraft: true,
      headRefOid: 'c'.repeat(40),
      updatedAt: '2026-12-24T10:05:00Z',
    };

    const response = await graphql('query { repository { pullRequest { isDraft } } }');

    await expect(response.json()).resolves.toStrictEqual({
      data: { repository: { pullRequest: github.pullRequest } },
    });
  });

  it('answers the main-thread query with the main-thread comments', async () => {
    const comment = { fullDatabaseId: '1', body: 'Hello', viewerDidAuthor: false };
    github.mainThread.push(comment);

    const response = await graphql(mainThreadQuery);

    await expect(response.json()).resolves.toMatchObject({
      data: { repository: { pullRequest: { comments: { nodes: [comment] } } } },
    });
  });
});
