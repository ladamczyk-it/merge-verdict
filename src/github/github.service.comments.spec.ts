import { RetryableError } from '#src/common/retryable-error.js';

import { createOctokit } from './create-octokit.js';
import { GitHubError } from './github-error.js';
import { GitHubService } from './github.service.js';

import { appEnv, councilCase, fakeGitHub } from '../../test/helpers/fakeGitHub.js';

let github: ReturnType<typeof fakeGitHub>;
let service: GitHubService;

beforeEach(() => {
  github = fakeGitHub();
  service = new GitHubService(createOctokit(appEnv));
});

afterEach(() => {
  github.restore();
});

const comment = (id: string) => ({
  fullDatabaseId: id,
  body: `Comment ${id}`,
  viewerDidAuthor: false,
  author: { __typename: 'User', login: 'octocat' },
  createdAt: '2026-12-01T10:00:00Z',
  updatedAt: '2026-12-02T10:00:00Z',
  isMinimized: false,
});
const threadComment = (id: string) => ({
  ...comment(id),
  originalCommit: { oid: 'b'.repeat(40) },
});
const thread = (id: string, comments = [threadComment('1')]) => ({
  id,
  isResolved: true,
  resolvedBy: { login: 'hubot' },
  isOutdated: true,
  path: 'src/a.ts',
  subjectType: 'LINE' as const,
  diffSide: 'RIGHT' as const,
  startDiffSide: 'LEFT' as const,
  line: 12,
  startLine: 10,
  originalLine: 8,
  originalStartLine: 6,
  comments,
});
const review = (id: string) => ({
  ...comment(id),
  state: 'APPROVED' as const,
  commit: { oid: 'c'.repeat(40) },
});

describe('readComments', () => {
  it('returns every field of a thread, a main-thread comment and a review', async () => {
    github.threads.push(thread('T1'));
    github.mainThread.push(comment('2'));
    github.reviews.push(review('3'));

    await expect(service.readComments(councilCase)).resolves.toStrictEqual({
      threads: [thread('T1')],
      mainThread: [comment('2')],
      reviews: [review('3')],
    });
  });
});

const ids = (count: number) => Array.from({ length: count }, (_, index) => String(index + 1));

describe('readComments paging', () => {
  it('returns all 101 threads', async () => {
    github.threads.push(...ids(101).map((id) => thread(id)));

    const { threads } = await service.readComments(councilCase);

    expect(threads.map(({ id }) => id)).toStrictEqual(ids(101));
  });

  it('returns all 101 comments of a thread, in order', async () => {
    github.threads.push(thread('T1', ids(101).map(threadComment)));

    const { threads } = await service.readComments(councilCase);

    expect(threads[0].comments).toStrictEqual(ids(101).map(threadComment));
  });

  it('returns all 101 main-thread comments', async () => {
    github.mainThread.push(...ids(101).map(comment));

    const { mainThread } = await service.readComments(councilCase);

    expect(mainThread).toStrictEqual(ids(101).map(comment));
  });

  it('returns all 101 reviews', async () => {
    github.reviews.push(...ids(101).map(review));

    const { reviews } = await service.readComments(councilCase);

    expect(reviews).toStrictEqual(ids(101).map(review));
  });
});

const answerWith = (data: object) =>
  new Response(JSON.stringify({ data }), {
    headers: { 'content-type': 'application/json' },
  });
const onePage = (nodes: object[], hasNextPage = false) => ({
  pageInfo: { hasNextPage, endCursor: '100' },
  nodes,
});
const noThreads = () => answerWith({ repository: { pullRequest: { reviewThreads: onePage([]) } } });
const noMainThread = () => answerWith({ repository: { pullRequest: { comments: onePage([]) } } });
const threadWithMoreComments = () =>
  answerWith({
    repository: {
      pullRequest: {
        reviewThreads: onePage([{ ...thread('T1'), comments: onePage([], true) }]),
      },
    },
  });

describe('readComments failures', () => {
  it.each<[string, () => Response[]]>([
    ['threads', () => []],
    ["a thread's second page", () => [threadWithMoreComments()]],
    ['main thread', () => [noThreads()]],
    ['reviews', () => [noThreads(), noMainThread()]],
  ])('asks for a retry when the %s listing comes back empty', async (_listing, earlier) => {
    github.graphqlAnswers.push(...earlier(), new Response(''));

    await expect(service.readComments(councilCase)).rejects.toThrow(RetryableError);
  });

  it('reports a refusal of the last listing', async () => {
    github.graphqlAnswers.push(noThreads(), noMainThread());
    github.failGraphql('FORBIDDEN');

    const reading = service.readComments(councilCase);

    await expect(reading).rejects.toThrow(GitHubError);
    await expect(reading).rejects.toMatchObject({ reason: 'refused' });
  });
});

describe('readComments values', () => {
  it('keeps a large id as the exact string', async () => {
    github.mainThread.push(comment('9007199254740993'));

    const { mainThread } = await service.readComments(councilCase);

    expect(mainThread[0].fullDatabaseId).toBe('9007199254740993');
  });

  it('keeps a deleted author as null', async () => {
    github.mainThread.push({ ...comment('1'), author: null });

    const { mainThread } = await service.readComments(councilCase);

    expect(mainThread[0].author).toBeNull();
  });
});
