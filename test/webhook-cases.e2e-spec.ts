import { setTimeout as sleep } from 'node:timers/promises';

import { jest } from '@jest/globals';
import { Logger } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import request from 'supertest';

import { VerdictConfig } from '#src/config/verdict-config.dto.js';
import { OrchestratorService } from '#src/verdict/orchestrator.service.js';
import { PrismaService } from '#src/prisma/prisma.service.js';

import { appEnv, fakeGitHub, refusal, sign } from './helpers/fakeGitHub.js';
import { getApp } from './helpers/getApp.js';

import type { INestApplication } from '@nestjs/common';

// Its own repository, so that only the cases of this spec are read and deleted.
const repo = 'acme/webhook';

let app: INestApplication;
let database: PrismaService;
let github: ReturnType<typeof fakeGitHub>;
let run: jest.SpiedFunction<OrchestratorService['run']>;

beforeAll(() => {
  database = new PrismaService();
});

beforeEach(async () => {
  // The startup sweep runs every queued case, so one left by another spec would show up in `run`.
  await database.case.deleteMany();
  github = fakeGitHub();
  app = await getApp();
  await app.get(SchedulerRegistry).getCronJob('retry-sweeper').stop();
  run = jest.spyOn(app.get(OrchestratorService), 'run');
});

afterEach(async () => {
  await database.case.deleteMany({ where: { repo } });
  await app.close();
  github.restore();
  jest.restoreAllMocks();
});

afterAll(async () => {
  await database.$disconnect();
});

interface Overrides {
  action?: string;
  changes?: object;
  repo?: string;
  pullRequest?: object;
  headSha?: string;
}

const event = (overrides: Overrides = {}) => ({
  action: overrides.action ?? 'opened',
  changes: overrides.changes,
  installation: { id: 456 },
  repository: { full_name: overrides.repo ?? repo },
  pull_request: {
    number: 7,
    title: 'Add a cart',
    body: 'Adds a cart.',
    draft: false,
    updated_at: '2026-12-24T10:00:00Z',
    user: { login: 'octocat', type: 'User' },
    base: { ref: 'main', sha: 'a'.repeat(40) },
    head: { ref: 'cart', sha: overrides.headSha ?? 'b'.repeat(40) },
    ...overrides.pullRequest,
  },
});

const deliver = (payload: object) => {
  const body = JSON.stringify(payload);

  return request(app.getHttpServer())
    .post('/webhooks/github')
    .set({
      'content-type': 'application/json',
      'x-github-event': 'pull_request',
      'x-hub-signature-256': sign(body),
    })
    .send(body);
};

const cases = () => database.case.findMany({ where: { repo }, orderBy: { id: 'asc' } });

const runIds = () => run.mock.calls.map(([id]) => id);

/** Long enough for a queued case to be run, if one were. */
const settle = () => sleep(300);

describe('an opened pull request', () => {
  it('is answered with the id of a new case, posts an opener comment, and is run once', async () => {
    const response = await deliver(event());
    await settle();

    const [created] = await cases();
    expect(response.status).toBe(202);
    expect(response.body).toStrictEqual({ caseId: created.id });
    expect(created.installationId).toBe(456n);
    expect(runIds()).toStrictEqual([created.id]);
    expect(github.mainThread).toHaveLength(1);
    expect(github.mainThread[0].body).toBe(
      `Case ${created.id} has been registered. The court will begin the hearing shortly.\n\n<!-- merge-verdict:case=${created.id}-${created.createdAt.getTime()}:opener -->`
    );
  });

  it('still accepts and runs the case when posting the opener comment fails', async () => {
    github.refuse(500);
    const warned = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    const response = await deliver(event());
    await settle();

    const [created] = await cases();
    expect(response.status).toBe(202);
    expect(response.body).toStrictEqual({ caseId: created.id });
    expect(runIds()).toStrictEqual([created.id]);
    expect(github.mainThread).toStrictEqual([]);
    expect(warned).toHaveBeenCalledWith(expect.stringContaining(`case ${created.id}`));
  });
});

describe('a pull request whose title matches a skip rule', () => {
  it('opens no case, posts no comment and is not run', async () => {
    app.get(VerdictConfig).skip_titles = { [repo]: ['^Add a'] };
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);

    const response = await deliver(event());
    await settle();

    expect(response.body).toStrictEqual({ ignored: 'the title matches a skip rule' });
    expect(await cases()).toStrictEqual([]);
    expect(runIds()).toStrictEqual([]);
    expect(github.mainThread).toStrictEqual([]);
  });
});

const comment = (body: string, user = { login: 'octocat', type: 'User' }) => ({
  action: 'created',
  installation: { id: 456 },
  repository: { full_name: repo },
  issue: { number: 7, pull_request: {} },
  comment: { body, user },
});

const deliverComment = (payload: object) => {
  const body = JSON.stringify(payload);

  return request(app.getHttpServer())
    .post('/webhooks/github')
    .set({
      'content-type': 'application/json',
      'x-github-event': 'issue_comment',
      'x-hub-signature-256': sign(body),
    })
    .send(body);
};

describe('a push after a verdict', () => {
  it('opens no case and posts one hint; the command then opens one', async () => {
    await deliver(event());
    await settle();
    const [first] = await cases();
    await database.case.update({ where: { id: first.id }, data: { status: 'RESOLVED_APPROVED' } });
    const headSha = 'c'.repeat(40);

    await deliver(
      event({
        action: 'synchronize',
        headSha,
        pullRequest: { updated_at: '2026-12-24T10:05:00Z' },
      })
    );
    await settle();

    await expect(cases()).resolves.toHaveLength(1);
    expect(github.mainThread.map(({ body }) => body)).toContainEqual(
      expect.stringContaining(`case=${first.id}-${first.createdAt.getTime()}:hint`)
    );

    github.restPullRequest = {
      ...event({ headSha, pullRequest: { updated_at: '2026-12-24T10:06:00Z' } }).pull_request,
      state: 'open',
    };
    const response = await deliverComment(comment(' /mv-review '));
    await settle();

    const [, second] = await cases();
    expect(response.body).toStrictEqual({ caseId: second.id });
    expect(second).toMatchObject({ headSha, isRequested: true });
    expect(runIds()).toStrictEqual([first.id, second.id]);
  });
});

describe('a hint that cannot be posted', () => {
  it('is tried again on the next push', async () => {
    await deliver(event());
    await settle();
    const [first] = await cases();
    await database.case.update({ where: { id: first.id }, data: { status: 'RESOLVED_APPROVED' } });
    const push = (headSha: string, updatedAt: string) =>
      deliver(event({ action: 'synchronize', headSha, pullRequest: { updated_at: updatedAt } }));
    const warned = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    github.refuse(500);

    await push('c'.repeat(40), '2026-12-24T10:05:00Z');
    await settle();
    await push('d'.repeat(40), '2026-12-24T10:06:00Z');
    await settle();

    expect(warned).toHaveBeenCalledWith(expect.stringContaining(`case ${first.id}`));
    expect(github.mainThread.filter(({ body }) => body.includes(':hint'))).toHaveLength(1);
  });
});

describe('a comment that opens no case', () => {
  // Each differs from a comment that would open one in a single trait.
  it.each([
    ['other text', comment('please /mv-review'), 'write', 'open'],
    ['a bot', comment('/mv-review', { login: 'ci', type: 'Bot' }), 'write', 'open'],
    ['a reader', comment('/mv-review'), 'read', 'open'],
    ['a closed pull request', comment('/mv-review'), 'write', 'closed'],
  ])('is ignored for %s', async (_what, payload, permission, state) => {
    github.permission = permission;
    github.restPullRequest = { ...event().pull_request, state };

    const response = await deliverComment(payload);

    expect(response.body).toStrictEqual({ ignored: expect.any(String) });
    await expect(cases()).resolves.toStrictEqual([]);
  });
});

describe('a delayed webhook', () => {
  it('runs the case and posts the opener only when the wait ends', async () => {
    app.get(VerdictConfig).webhook_delay_seconds = 1;

    await deliver(event());
    await settle();

    expect(runIds()).toStrictEqual([]);
    expect(github.mainThread).toStrictEqual([]);

    await sleep(1000);

    const [created] = await cases();
    expect(runIds()).toStrictEqual([created.id]);
    expect(github.mainThread).toHaveLength(1);
  });

  it('is not waited for after a review command, and the case is run once', async () => {
    app.get(VerdictConfig).webhook_delay_seconds = 1;
    github.restPullRequest = { ...event().pull_request, state: 'open' };
    await deliver(event());

    const response = await deliverComment(comment('/mv-review'));
    await settle();

    const [created, ...others] = await cases();
    expect(others).toStrictEqual([]);
    expect(response.body).toStrictEqual({ caseId: created.id });
    expect(created.isRequested).toBe(true);
    expect(runIds()).toStrictEqual([created.id]);

    await sleep(1000);

    expect(runIds()).toStrictEqual([created.id]);
  });

  it('is not waited for when a review command opens the case', async () => {
    app.get(VerdictConfig).webhook_delay_seconds = 60;
    github.restPullRequest = { ...event().pull_request, state: 'open' };

    await deliverComment(comment('/mv-review'));
    await settle();

    const [created] = await cases();
    expect(runIds()).toStrictEqual([created.id]);
  });
});

describe('a new commit on the pull request', () => {
  it('supersedes the running case and runs a new one', async () => {
    await deliver(event());
    await settle();

    const response = await deliver(
      event({
        action: 'synchronize',
        headSha: 'c'.repeat(40),
        pullRequest: { updated_at: '2026-12-24T10:05:00Z' },
      })
    );
    await settle();

    const [first, second] = await cases();
    expect(response.body).toStrictEqual({ caseId: second.id });
    expect(first.status).toBe('SUPERSEDED');
    expect(runIds()).toStrictEqual([first.id, second.id]);
  });
});

describe('an edited pull request', () => {
  it('gets a case when its base branch changed', async () => {
    const response = await deliver(
      event({ action: 'edited', changes: { base: { ref: { from: 'develop' } } } })
    );

    const [created] = await cases();
    expect(response.body).toStrictEqual({ caseId: created.id });
  });

  it('gets no case when only its title changed', async () => {
    const response = await deliver(
      event({ action: 'edited', changes: { title: { from: 'Cart' } } })
    );
    await settle();

    expect(response.status).toBe(202);
    expect(response.body).toStrictEqual({ ignored: 'this action does not start a case' });
    await expect(cases()).resolves.toStrictEqual([]);
    expect(runIds()).toStrictEqual([]);
  });
});

describe('an event that does not start a case', () => {
  const user = { login: 'octocat', type: 'User' };

  it.each([
    ['a closed', { action: 'closed' }, 'write', 'this action does not start a case'],
    ['a draft', { pullRequest: { draft: true } }, 'write', 'the pull request is a draft'],
    [
      'a bot',
      { pullRequest: { user: { ...user, type: 'Bot' } } },
      'write',
      'the pull request was opened by a bot',
    ],
    ['a null user', { pullRequest: { user: null } }, 'write', 'the author has no write access'],
    ['an author with read access', {}, 'read', 'the author has no write access'],
  ])('answers %s pull request with its reason', async (_case, overrides, permission, ignored) => {
    github.permission = permission;

    const response = await deliver(event(overrides));
    await settle();

    expect(response.status).toBe(202);
    expect(response.body).toStrictEqual({ ignored });
    await expect(cases()).resolves.toStrictEqual([]);
    expect(runIds()).toStrictEqual([]);
  });

  it('does not ask GitHub about a null user', async () => {
    await deliver(event({ pullRequest: { user: null } }));

    expect(github.requests).toStrictEqual([]);
  });
});

describe('with TARGET_EVENTS=opened', () => {
  let targetEvents: { restore: () => void };

  // Before the app is created: getApp copies appEnv over process.env.
  beforeAll(() => {
    targetEvents = jest.replaceProperty(appEnv, 'TARGET_EVENTS', 'opened');
  });

  afterAll(() => {
    targetEvents.restore();
  });

  it('ignores a synchronize event', async () => {
    const response = await deliver(event({ action: 'synchronize' }));
    await settle();

    expect(response.status).toBe(202);
    expect(response.body).toStrictEqual({ ignored: 'this action does not start a case' });
    await expect(cases()).resolves.toStrictEqual([]);
    expect(runIds()).toStrictEqual([]);
  });
});

describe('with two listed installations', () => {
  let installations: { restore: () => void };

  // Before the app is created: getApp copies appEnv over process.env.
  beforeAll(() => {
    installations = jest.replaceProperty(appEnv, 'GITHUB_APP_INSTALLATION_ID', '456,789');
  });

  afterAll(() => {
    installations.restore();
  });

  const eventOf = (installationId: number, pullRequest: object = {}) => ({
    ...event({ pullRequest }),
    installation: { id: installationId },
  });

  // One app for all three events: afterEach restores the list, so a second test would not see it.
  it('opens a case for each listed one, and posts an unconfigured notice for another without a case', async () => {
    const refused = await deliver(eventOf(999));
    await settle();

    expect(refused.status).toBe(202);
    expect(refused.body).toStrictEqual({
      ignored: "the event is not from Merge Verdict's installation",
    });
    await expect(cases()).resolves.toStrictEqual([]);
    expect(github.requests.map(({ path }) => path)).toStrictEqual([
      `/repos/${repo}/issues/7/comments`,
    ]);
    expect(github.installationsUsed()).toStrictEqual(['999']);
    expect(github.mainThread).toHaveLength(1);
    expect(github.mainThread[0].body).toBe(
      'This Merge Verdict app is not configured to work with this user or organization.\n\nFollow the docs to set up your own GitHub App: https://github.com/ladamczyk-it/merge-verdict/blob/master/docs/install.md\n\n<!-- merge-verdict:unconfigured -->'
    );
    const afterRefused = github.requests.length;

    const first = await deliver(eventOf(789));
    await settle();

    const [ofFirst] = await cases();
    expect(first.body).toStrictEqual({ caseId: ofFirst.id });
    expect(ofFirst.installationId).toBe(789n);
    expect(github.requests.slice(afterRefused).map(({ path }) => path)).toStrictEqual([
      `/repos/${repo}/collaborators/octocat/permission`,
      `/repos/${repo}/issues/7/comments`,
    ]);
    expect(github.installationsUsed().slice(afterRefused)).toStrictEqual(['789', '789']);
    const start = github.requests.length;

    const second = await deliver(eventOf(456, { number: 8 }));
    await settle();

    const [, ofSecond] = await cases();
    expect(second.body).toStrictEqual({ caseId: ofSecond.id });
    expect(ofSecond.installationId).toBe(456n);
    expect(github.installationsUsed().slice(start)).toStrictEqual(['456', '456']);
  });

  it.each([
    ['synchronize', { action: 'synchronize' }],
    ['draft', { pullRequest: { draft: true } }],
    ['bot', { pullRequest: { user: { login: 'dependabot[bot]', type: 'Bot' } } }],
  ])('does not notify an unlisted installation on a %s pull request', async (_case, overrides) => {
    const response = await deliver({
      ...event(overrides),
      installation: { id: 999 },
    });
    await settle();

    expect(response.status).toBe(202);
    expect(response.body).toStrictEqual({
      ignored: "the event is not from Merge Verdict's installation",
    });
    await expect(cases()).resolves.toStrictEqual([]);
    expect(github.requests).toStrictEqual([]);
    expect(github.tokenRequests).toStrictEqual([]);
  });

  it('still answers 202 gracefully when posting the unconfigured notice fails', async () => {
    github.refuse(500);
    const warned = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    const response = await deliver(eventOf(999));
    await settle();

    expect(response.status).toBe(202);
    expect(response.body).toStrictEqual({
      ignored: "the event is not from Merge Verdict's installation",
    });
    await expect(cases()).resolves.toStrictEqual([]);
    expect(github.mainThread).toStrictEqual([]);
    expect(warned).toHaveBeenCalledWith(expect.stringContaining('unconfigured notice'));
  });
});

describe('a delivery that is not news', () => {
  it('answers the same delivery twice with: already has a case', async () => {
    await deliver(event());
    await settle();

    const response = await deliver(event());
    await settle();

    expect(response.status).toBe(202);
    expect(response.body).toStrictEqual({ ignored: 'this commit already has a case' });
    const [only, ...others] = await cases();
    expect(others).toStrictEqual([]);
    expect(runIds()).toStrictEqual([only.id]);
  });

  it('answers a late delivery with: a newer event was already handled', async () => {
    await deliver(event({ pullRequest: { updated_at: '2026-12-24T10:05:00Z' } }));
    await settle();

    const response = await deliver(event({ action: 'synchronize', headSha: 'c'.repeat(40) }));
    await settle();

    expect(response.status).toBe(202);
    expect(response.body).toStrictEqual({
      ignored: 'a newer event of this pull request was already handled',
    });
    const [only, ...others] = await cases();
    expect(others).toStrictEqual([]);
    expect(runIds()).toStrictEqual([only.id]);
  });
});

describe('a pull request without a description', () => {
  it('is saved with an empty one', async () => {
    await deliver(event({ pullRequest: { body: null } }));

    await expect(cases()).resolves.toMatchObject([{ prBody: '' }]);
  });
});

describe('an event with a malformed field', () => {
  it('is refused with 400 and creates no case', async () => {
    const response = await deliver(event({ repo: 'acme/..' }));
    await settle();

    expect(response.status).toBe(400);
    expect(response.body.message).toMatch('repo: ');
    expect(github.requests).toStrictEqual([]);
    expect(runIds()).toStrictEqual([]);
    await expect(database.case.findMany({ where: { repo: 'acme/..' } })).resolves.toStrictEqual([]);
  });
});

describe('an access check that GitHub does not answer', () => {
  const unavailable = 'GitHub did not say whether the user has write access';

  it('answers a refusal with 503, no case and one warning', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    github.permissionAnswers.push(refusal(403));

    const response = await deliver(event());
    await settle();

    expect(response.status).toBe(503);
    expect(response.body.message).toBe(unavailable);
    await expect(cases()).resolves.toStrictEqual([]);
    expect(runIds()).toStrictEqual([]);
    expect(warn.mock.calls).toStrictEqual([
      [expect.stringMatching(/^acme\/webhook#7: check write access failed with status 403/)],
    ]);
  });

  it('answers 503 in under 10 seconds and creates no case', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    github.permissionAnswers.push('unanswered');
    const startedAt = Date.now();

    const response = await deliver(event());

    expect(Date.now() - startedAt).toBeLessThan(10_000);
    expect(response.status).toBe(503);
    expect(response.body.message).toBe(unavailable);
    await expect(cases()).resolves.toStrictEqual([]);
  }, 15_000);
});
