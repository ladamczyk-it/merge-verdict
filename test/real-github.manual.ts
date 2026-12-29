// Checks what only GitHub can show, by posting to a throwaway pull request. Run it by hand: it
// writes comments and a review and deletes one comment, so `npm test` leaves it out:
//   REAL_GITHUB_REPO=owner/merge-verdict-test REAL_GITHUB_PR=1 NODE_OPTIONS=--experimental-vm-modules node --env-file=.env node_modules/jest/bin/jest.js --testRegex 'real-github.manual.ts$'
// The login comes from .env: GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY and GITHUB_APP_INSTALLATION_ID.
// Give the App Pull requests and Contents read and write: with a personal token, GitHub refused to
// resolve a thread without Contents write. Run with an App on 2026-12-26: all checks passed. The
// three fence checks added on 2026-12-27 have not run yet.
import { jest } from '@jest/globals';

import { buildBody } from '#src/github/comment-body.js';
import { createOctokit } from '#src/github/create-octokit.js';
import { GitHubService } from '#src/github/github.service.js';

jest.setTimeout(120_000);

const required = (env: NodeJS.ProcessEnv, name: string): string => {
  const value = env[name];

  if (!value) {
    throw new Error(`set ${name}: see the header of test/real-github.manual.ts`);
  }

  return value;
};

const readTarget = (env: NodeJS.ProcessEnv) => ({
  repo: required(env, 'REAL_GITHUB_REPO'),
  prNumber: Number(required(env, 'REAL_GITHUB_PR')),
});

const print = (label: string, value: unknown): void => {
  process.stdout.write(`${label}: ${JSON.stringify(value)}\n`);
};

// The mention is the repository's owner, so a failure notifies no stranger.
const hostileText = (owner: string): string =>
  [
    `Mention @${owner} and &#64;${owner}.`,
    '![image](https://example.com/image.png)',
    '<img src="https://example.com/tag.png">',
    '```suggestion\nbackticks\n```',
    '~~~ suggestion\ntildes\n~~~',
    '```&Tab;suggestion\ntab entity\n```',
    'end of the hostile comment',
  ].join('\n\n');

// Posted without buildBody, to show that the patterns below do match GitHub's HTML.
const controlText = (owner: string): string =>
  [
    `Mention @${owner}.`,
    '![image](https://example.com/image.png)',
    '```suggestion\nbackticks\n```',
  ].join('\n\n');

// What each must not become in the rendered comment. If the control fails, correct the pattern
// from the control HTML that the run prints.
const forbidden = {
  'mention link': /(user|team)-mention/,
  image: /<img\b/,
  suggestion: /suggested[ -]change|js-suggest/i,
};

const findForbidden = (html: string): string[] =>
  Object.entries(forbidden)
    .filter(([, pattern]) => pattern.test(html))
    .map(([what]) => what);

// Each code block on its own, so a check cannot match text that spans two of them.
const codeBlocks = (html: string): string[] => html.match(/<pre\b[\s\S]*?<\/pre>/g) ?? [];

describe('real GitHub', () => {
  let octokit: ReturnType<ReturnType<typeof createOctokit>['for']>;
  let service: GitHubService;
  let reviewCase: Parameters<GitHubService['openThread']>[0];
  let pull: { owner: string; repo: string; pull_number: number };
  let path: string;
  let line: number;
  let first: Awaited<ReturnType<GitHubService['openThread']>>;

  const open = (code: string, objection: string, atLine = line) =>
    service.openThread(
      reviewCase,
      {
        code,
        severity: 'low',
        title: `manual check ${code}`,
        objection,
        startLine: atLine,
        endLine: atLine,
      },
      { type: 'line', path, startLine: atLine, endLine: atLine }
    );

  const readComment = async (id: bigint) => {
    const { data } = await octokit.rest.pulls.getReviewComment({
      ...pull,
      comment_id: Number(id),
    });

    return data;
  };

  // Posts the body as it is, and gives GitHub's rendering of it.
  const renderRaw = async (body: string): Promise<string> => {
    const { data } = await octokit.rest.pulls.createReviewComment({
      ...pull,
      commit_id: reviewCase.headSha,
      path,
      line,
      side: 'RIGHT',
      body,
      mediaType: { format: 'full' },
    });

    return data.body_html ?? '';
  };

  // Posts model text as the service does.
  const render = (code: string, text: string): Promise<string> =>
    renderRaw(
      buildBody(text, `<!-- merge-verdict:manual=${reviewCase.createdAt.getTime()}:${code} -->`)
    );

  const replyToFirst = (turn: number) =>
    service.reply(
      reviewCase,
      { code: 'C1', githubRootCommentId: first.rootCommentId, githubThreadId: first.threadId },
      turn,
      `reply of turn ${turn}`
    );

  beforeAll(async () => {
    const { repo, prNumber } = readTarget(process.env);
    const [owner, name] = repo.split('/');
    pull = { owner, repo: name, pull_number: prNumber };
    const installations = createOctokit(process.env);
    octokit = installations.for(null);
    service = new GitHubService(installations);

    const { data } = await octokit.rest.pulls.get(pull);
    // The creation time goes into every marker, so no run finds the comments of another.
    reviewCase = {
      id: 1,
      createdAt: new Date(),
      repo,
      prNumber,
      headSha: data.head.sha,
      installationId: null,
    };

    const { data: files } = await octokit.rest.pulls.listFiles(pull);
    const file = files.find(({ status, patch }) => status !== 'removed' && patch);

    if (!file) {
      throw new Error(`pull request ${prNumber} has no changed file with a text diff`);
    }

    path = file.filename;
    line = Number(/^@@ -\S+ \+(\d+)/m.exec(file.patch ?? '')?.[1]);
  });

  it('tells whether the author of the pull request has write access', async () => {
    const { data } = await octokit.rest.pulls.get(pull);
    const username = data.user.login;

    const hasWriteAccess = await service.hasWriteAccess(
      reviewCase.repo,
      username,
      reviewCase.installationId
    );
    print('write access', { username, hasWriteAccess });

    expect(hasWriteAccess).toStrictEqual(expect.any(Boolean));
  });

  it('reads the same pull request state as REST does', async () => {
    const { data } = await octokit.rest.pulls.get(pull);

    const state = await service.readPullRequestState(reviewCase);
    print('pull request state', state);

    expect(state).toStrictEqual({
      isDraft: data.draft,
      headSha: data.head.sha,
      updatedAt: new Date(data.updated_at),
    });
  });

  it('opens a thread on a line once', async () => {
    first = await open('C1', 'A line comment.');

    await expect(open('C1', 'A line comment.')).resolves.toStrictEqual(first);
    await expect(readComment(first.rootCommentId)).resolves.toMatchObject({ subject_type: 'line' });

    // The service returns the first marked comment, so only the listing shows a second post.
    const marker = `case=1-${reviewCase.createdAt.getTime()}:claim=C1:turn=1 `;
    const comments = await octokit.paginate(octokit.rest.pulls.listReviewComments, pull);

    expect(comments.filter(({ body }) => body.includes(marker))).toHaveLength(1);
  });

  it('comments on the file for a line outside the diff', async () => {
    const { rootCommentId } = await open('C2', 'A line outside the diff.', 1_000_000);

    await expect(readComment(rootCommentId)).resolves.toMatchObject({ subject_type: 'file' });
  });

  it('leaves one reply after the same reply twice', async () => {
    await replyToFirst(2);
    await replyToFirst(2);

    const comments = await octokit.paginate(octokit.rest.pulls.listReviewComments, pull);
    const replies = comments.filter(
      ({ in_reply_to_id }) => in_reply_to_id === Number(first.rootCommentId)
    );

    expect(replies).toHaveLength(1);
  });

  it('renders a hostile comment without mention, image or suggestion', async () => {
    const controlHtml = await renderRaw(controlText(pull.owner));
    print('unsanitized control comment', controlHtml);
    const html = await render('hostile', hostileText(pull.owner));
    print('hostile comment', html);

    expect(findForbidden(controlHtml)).toStrictEqual(['mention link', 'image', 'suggestion']);
    expect(html).toContain('end of the hostile comment');
    expect(findForbidden(html)).toStrictEqual([]);
  });

  // Control: if GitHub does not show the note and the marker as code here, the two checks below prove nothing.
  it('shows the note and the marker as code in an open fence that buildBody does not touch', async () => {
    const note = 'control note inside the open fence';
    const html = await renderRaw(
      `\`\`\`\n${note}\n\n<!-- merge-verdict:manual=${reviewCase.createdAt.getTime()}:control -->`
    );
    print('open fence control comment', html);

    const inCode = codeBlocks(html).some(
      (block) => block.includes(note) && block.includes('merge-verdict:manual=')
    );
    expect(inCode).toBe(true);
  });

  it('keeps the marker out of an open fence of 35,000 lines and shows the note outside code', async () => {
    const html = await render('unclosed', `\`\`\`\n${'a\n'.repeat(35_000)}`);
    print('open fence of 35,000 lines', html.slice(-500));

    expect(html).not.toContain('merge-verdict:manual=');
    expect(html).toContain('[shortened]');
    expect(codeBlocks(html).some((block) => block.includes('[shortened]'))).toBe(false);
  });

  it('keeps the marker out of an open quoted fence', async () => {
    const html = await render('quoted', '> ```\n> quoted code');
    print('open quoted fence', html);

    expect(html).not.toContain('merge-verdict:manual=');
  });

  it('resolves, resolves again and reopens without an error', async () => {
    const results = {
      resolve: await service.resolveThread(first.threadId, null),
      resolveAgain: await service.resolveThread(first.threadId, null),
      reopen: await service.reopenThread(first.threadId, null),
    };
    print('thread results', results);

    expect(results).toStrictEqual({
      resolve: expect.any(Boolean),
      resolveAgain: expect.any(Boolean),
      reopen: expect.any(Boolean),
    });
  });

  const listReviews = () => octokit.paginate(octokit.rest.pulls.listReviews, pull);

  let blockingReviewId: number;

  // Fails if GitHub lets a later COMMENT review lift the REQUEST_CHANGES of the same author.
  it('keeps the block after a later comment review', async () => {
    blockingReviewId = Number(
      await service.submitReview(
        { ...reviewCase, id: 2 },
        'REQUEST_CHANGES',
        'manual check: blocking review'
      )
    );
    const commentReviewId = Number(
      await service.submitReview(
        { ...reviewCase, id: 3 },
        'COMMENT',
        'manual check: later comment review'
      )
    );

    const reviews = await listReviews();
    const seen = reviews
      .filter(({ id }) => id === blockingReviewId || id === commentReviewId)
      .map(({ id, state }) => ({ id, state }));
    print('reviews after the comment review', seen);

    expect(seen).toStrictEqual([
      { id: blockingReviewId, state: 'CHANGES_REQUESTED' },
      { id: commentReviewId, state: 'COMMENTED' },
    ]);
  });

  // Fails if GitHub refuses the App the dismissal of its own review: the service only warns.
  it('dismisses its own blocking review', async () => {
    await service.dismissBlockingReviews(reviewCase, 'manual check: dismissed');

    const reviews = await listReviews();
    const seen = reviews.find(({ id }) => id === blockingReviewId);
    print('review after the dismissal', { id: seen?.id, state: seen?.state });

    expect(seen?.state).toBe('DISMISSED');
  });

  // Fails if GitHub answers the reopening of an open thread with an error that the service throws.
  it('reopens a thread that is already open', async () => {
    const { threadId } = await open('C3', 'A thread that nobody resolved.');

    const reopened = await service.reopenThread(threadId, null);
    print('reopen of an open thread', reopened);

    expect(reopened).toStrictEqual(expect.any(Boolean));
  });

  it('accepts a reply after the root comment was deleted', async () => {
    await octokit.rest.pulls.deleteReviewComment({
      ...pull,
      comment_id: Number(first.rootCommentId),
    });

    await expect(replyToFirst(3)).resolves.toBeUndefined();
  });

  it('submits the final review once', async () => {
    const submit = () => service.submitReview(reviewCase, 'COMMENT', 'manual check: final review');
    const reviewId = await submit();

    await expect(submit()).resolves.toBe(reviewId);

    const marker = `case=1-${reviewCase.createdAt.getTime()}:final `;
    const reviews = await octokit.paginate(octokit.rest.pulls.listReviews, pull);

    expect(reviews.filter(({ body }) => body.includes(marker))).toHaveLength(1);
  });

  it('stops and names REAL_GITHUB_REPO when it is unset', () => {
    expect(() => readTarget({})).toThrow('set REAL_GITHUB_REPO');
  });
});
