import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { jest } from '@jest/globals';

import { DocketService } from '#src/verdict/docket.service.js';
import { OrchestratorService } from '#src/verdict/orchestrator.service.js';
import { StenographerService } from '#src/verdict/stenographer.service.js';
import { parseDiff } from '#src/git/diff-lines.js';
import { createOctokit } from '#src/github/create-octokit.js';
import { GitHubService } from '#src/github/github.service.js';
import { PrismaService } from '#src/prisma/prisma.service.js';

import { appEnv, fakeGitHub, isTokenPath } from './fakeGitHub.js';

import type { Prisma } from '#generated/prisma/client.js';
import type { CaseStatus, ClaimStatus } from '#generated/prisma/enums.js';
import type { RunnerService } from '#src/adapters/runner.service.js';
import type { VerdictConfig } from '#src/config/verdict-config.dto.js';
import type { GitService } from '#src/git/git.service.js';

/** Line `n` of `src/a.ts` in the clone reads `const line<n> = <n>;`. */
export const sourceLines = Array.from({ length: 20 }, (_, i) => `const line${i + 1} = ${i + 1};`);

/** One hunk: lines 10 to 14 of `src/a.ts`. */
export const diffText = [
  'diff --git a/src/a.ts b/src/a.ts',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -10,5 +10,5 @@',
  ...sourceLines.slice(9, 14).map((line) => ` ${line}`),
  '',
].join('\n');

/** One hunk: lines 12 and 13 of `src/a.ts`, the newer part of `diffText`. */
export const followUpDiffText = [
  'diff --git a/src/a.ts b/src/a.ts',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -12,2 +12,2 @@',
  ` ${sourceLines[11]}`,
  '-const line13 = 0;',
  `+${sourceLines[12]}`,
  '',
].join('\n');

export const facts = {
  files: [
    { path: 'src/a.ts', added: 1, deleted: 1, category: 'src' as const, inDiff: 'full' as const },
    {
      path: 'a.lock',
      added: 9,
      deleted: 0,
      category: 'generated' as const,
      inDiff: 'ignored' as const,
    },
  ],
  totals: {
    src: { files: 1, added: 1, deleted: 1 },
    config: { files: 0, added: 0, deleted: 0 },
    test: { files: 0, added: 0, deleted: 0 },
    docs: { files: 0, added: 0, deleted: 0 },
    generated: { files: 1, added: 9, deleted: 0 },
  },
  coverage: { full: 1, partial: 0, too_large: 0, binary: 0, ignored: 1 },
};

export const claim = (title: string, fields: object = {}) => ({
  file: 'src/a.ts',
  startLine: 10,
  severity: 'WARNING',
  category: 'CORRECTNESS',
  title,
  objection: `${title} is wrong.`,
  ...fields,
});

export const fromComment = (ref: string, fields: object = {}) =>
  claim(`From ${ref}`, { sourceComment: ref, ...fields });

/** Claims that fill `count` of the 20 places ahead of any `NIT`. */
export const fillers = (count: number) =>
  Array.from({ length: count }, (_, i) => claim(`Filler ${i}`));

export const citation = {
  file: 'src/a.ts',
  startLine: 10,
  endLine: 10,
  quote: sourceLines[9],
};

export const claimsAnswer = (...claims: object[]) => ({ claims });

export const defense = (...answers: [code: string, status: string, fields?: object][]) => ({
  responses: answers.map(([code, status, fields]) => ({
    code,
    status,
    category: status === 'CONCEDED' ? 'VALID_DEFECT' : 'MISSING_REPO_CONTEXT',
    argument: `${code} is ${status}.`,
    ...(status !== 'CONCEDED' && { citation }),
    ...fields,
  })),
});

export const evaluation = (...answers: [code: string, status: string][]) => ({
  evaluations: answers.map(([code, status]) => ({
    code,
    status,
    category: status === 'DISMISSED' ? 'CONVINCED_BY_CITATION' : 'INSUFFICIENT_EVIDENCE',
    reason: `${code}: ${status}.`,
  })),
});

export const verdict = (summary: string, ...rulings: [code: string, status: string][]) => ({
  verdicts: rulings.map(([code, status]) => ({
    code,
    status,
    category: status === 'OVERRULED' ? 'PROSECUTOR_MISSED_CONTEXT' : 'CONCRETE_FAILURE_PATH',
    rationale: `${code}: ${status}.`,
  })),
  summary,
});

export const answerOld = (followUps: [code: string, status: string][], ...claims: object[]) => ({
  followUps: followUps.map(([code, status]) => ({ code, status, reason: `${code}: ${status}.` })),
  ...claimsAnswer(...claims),
});

export type EarlierClaim = [
  code: string,
  status: ClaimStatus,
  severity?: string,
  fields?: { isCourtThread?: boolean },
];

/** An earlier case whose claims were all posted, each in a thread `old-<code>` GitHub still has. */
export const addEarlierCase = async (
  { github, createCase }: FakeVerdict,
  status: CaseStatus,
  ...claims: EarlierClaim[]
) => {
  const rows = claims.map(([code, claimStatus, severity = 'WARNING', fields]) => {
    const githubThreadId = `old-${code}`;
    const rootCommentId = code.slice(1);
    github.threads.push({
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
      ...fields,
    };
  });
  const scope = { coverage: facts.coverage, ignoredFiles: [], droppedSeverities: [] };

  return createCase({
    status,
    claims: { create: rows },
    events: { create: { turn: 1, role: 'PROSECUTOR', payload: { claims: [], scope } } },
  });
};

interface RunnerCall {
  task: string;
  prompt: string;
  clonePath: string;
}

type Mocked<Method extends (...args: never[]) => unknown> = ReturnType<typeof jest.fn<Method>>;

// Written out, because TypeScript cannot name the inferred types in an export.
export interface FakeVerdict {
  github: ReturnType<typeof fakeGitHub>;
  prisma: PrismaService;
  docket: DocketService;
  git: {
    checkout: Mocked<GitService['checkout']>;
    diff: Mocked<GitService['diff']>;
    diffFollowUp: Mocked<GitService['diffFollowUp']>;
    remove: Mocked<GitService['remove']>;
  };
  config: VerdictConfig;
  orchestrator: OrchestratorService;
  clonePath: string;
  answers: (object | Error | (() => Promise<object>))[];
  calls: RunnerCall[];
  createCase: (data?: Partial<Prisma.CaseCreateInput>) => Promise<number>;
  close: () => Promise<void>;
}

/** The thread ids of the resolve and reopen mutations GitHub got, in order. */
export const mutatedThreads = ({ requests }: FakeVerdict['github']) =>
  requests
    .map(({ body }) => body as { query?: string; variables?: { threadId: string } } | undefined)
    .filter((body) => /^mutation\b.*\b(un)?resolveReviewThread\(/s.test(body?.query ?? ''))
    .map((body) => body?.variables?.threadId);

/** Runs `change` before GitHub gets each comment or review. `close` removes it. */
export const beforeEachPost = (change: (path: string, body: string) => unknown) => {
  const answer = globalThis.fetch;

  globalThis.fetch = async (input, init) => {
    const { pathname } = new URL(input as string);

    if (pathname !== '/graphql' && !isTokenPath(pathname)) {
      await change(pathname, String(init?.body));
    }

    return answer(input, init);
  };
};

/** Runs `action` once, as the first comment holding `text` is posted, before GitHub answers. */
export const whenPosting = (text: string, action: () => unknown) => {
  let isDone = false;

  beforeEachPost((_path, body) => {
    if (!isDone && body.includes(text)) {
      isDone = true;
      action();
    }
  });
};

export const fakeVerdict = async (): Promise<FakeVerdict> => {
  const github = fakeGitHub();
  const prisma = new PrismaService();
  const docket = new DocketService(prisma);
  const root = await mkdtemp(join(tmpdir(), 'fake-verdict-'));
  const clonePath = join(root, 'clone');
  await mkdir(join(clonePath, 'src'), { recursive: true });
  await writeFile(join(clonePath, 'src/a.ts'), `${sourceLines.join('\n')}\n`);
  // Outside the clone, with the same text: only the path check can refuse a citation of it.
  await writeFile(join(root, 'a.ts'), `${sourceLines.join('\n')}\n`);

  /** Taken by the runner calls, in order: an `Error` is thrown, a function gives the answer. */
  const answers: FakeVerdict['answers'] = [];
  const calls: RunnerCall[] = [];
  const createdIds: number[] = [];

  const runner = {
    run: jest.fn(async (task: string, prompt: string, path: string) => {
      calls.push({ task, prompt, clonePath: path });
      const answer = answers.shift();

      if (!answer || answer instanceof Error) {
        throw answer ?? new Error(`no answer queued for ${task}`);
      }

      return typeof answer === 'function' ? answer() : answer;
    }),
  };
  const git = {
    checkout: jest.fn<GitService['checkout']>().mockResolvedValue(clonePath),
    diff: jest
      .fn<GitService['diff']>()
      .mockResolvedValue({ text: diffText, facts, files: parseDiff(diffText) }),
    diffFollowUp: jest.fn<GitService['diffFollowUp']>().mockResolvedValue({
      text: followUpDiffText,
      facts,
      files: parseDiff(diffText),
      isIncremental: true,
    }),
    // The real one deletes folders under /tmp/merge-verdict.
    remove: jest.fn<GitService['remove']>().mockResolvedValue(),
  };
  const githubService = new GitHubService(createOctokit(appEnv));
  const config = {
    max_turns: 5,
    block_on_severities: ['BLOCKER'],
    roles: {
      prosecutor: { engine: 'claude', model: 'sonnet' },
      attorney: { engine: 'agy', model: 'gemini-helium' },
      judge: { engine: 'claude', model: 'opus' },
    },
  } as VerdictConfig;
  const orchestrator = new OrchestratorService(
    docket,
    runner as unknown as RunnerService,
    git as unknown as GitService,
    githubService,
    new StenographerService(githubService),
    config
  );

  return {
    github,
    prisma,
    docket,
    git,
    config,
    orchestrator,
    clonePath,
    answers,
    calls,
    createCase: async (data: Partial<Prisma.CaseCreateInput> = {}) => {
      const created = await prisma.case.create({
        data: {
          repo: 'acme/shop',
          prNumber: 7,
          baseSha: 'b'.repeat(40),
          headSha: 'a'.repeat(40),
          headRef: 'feature',
          prTitle: 'Title',
          ...data,
        },
      });
      createdIds.push(created.id);

      return created.id;
    },
    close: async () => {
      github.restore();
      await prisma.case.deleteMany({ where: { id: { in: createdIds } } });
      await prisma.$disconnect();
      await rm(root, { recursive: true, force: true });
    },
  };
};
