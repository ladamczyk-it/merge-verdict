import request from 'supertest';

import { PrismaService } from '#src/prisma/prisma.service.js';
import { renderFeedbackReport } from '#src/stats/stats-report.js';

import {
  claim,
  claimsAnswer,
  defense,
  evaluation,
  fakeVerdict,
  verdict,
} from './helpers/fakeVerdict.js';
import { getApp } from './helpers/getApp.js';

import type { INestApplication } from '@nestjs/common';

const repo = 'acme/stats';

let app: INestApplication;
let database: PrismaService;

beforeAll(async () => {
  database = new PrismaService();
  app = await getApp();
});

beforeEach(async () => {
  await database.case.deleteMany({ where: { repo } });
});

afterAll(async () => {
  await database.case.deleteMany({ where: { repo } });
  await app.close();
  await database.$disconnect();
});

const withSeededDebate = async <T>(run: (caseId: number) => Promise<T>): Promise<T> => {
  const court = await fakeVerdict();

  try {
    court.config.max_turns = 3;
    const caseId = await court.createCase({ repo });
    court.answers.push(
      claimsAnswer(
        claim('Missing guard', { category: 'SECURITY' }),
        claim('Wrong order', { startLine: 11, category: 'CORRECTNESS' })
      ),
      defense(
        ['C1', 'DEFENDED', { category: 'MISSING_REPO_CONTEXT' }],
        ['C2', 'DEFENDED', { category: 'MISSING_REPO_CONTEXT' }]
      ),
      evaluation(['C1', 'DISMISSED'], ['C2', 'UPHELD']),
      verdict('Ruled.', ['C2', 'SUSTAINED'])
    );
    await court.orchestrator.run(caseId);

    return await run(caseId);
  } finally {
    await court.close();
  }
};

describe('GET /stats/feedback and /stats/feedback/report', () => {
  it('refuses a non-local Host header with 403', async () => {
    const jsonRes = await request(app.getHttpServer())
      .get('/stats/feedback')
      .set('Host', 'evil.example');
    const htmlRes = await request(app.getHttpServer())
      .get('/stats/feedback/report')
      .set('Host', 'evil.example');

    expect(jsonRes.status).toBe(403);
    expect(htmlRes.status).toBe(403);
  });

  it('refuses an invalid query parameter with 400', async () => {
    const response = await request(app.getHttpServer()).get('/stats/feedback?task=INVALID');

    expect(response.status).toBe(400);
  });

  it('persists feedback across all 4 tasks and aggregates final claim outcomes', async () => {
    await withSeededDebate(async (caseId) => {
      const response = await request(app.getHttpServer()).get(`/stats/feedback?repo=${repo}`);

      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({
        filters: { repo },
        total: 7,
        cases: 1,
        repos: 1,
      });
      expect(response.body.buckets).toContainEqual({
        role: 'ATTORNEY',
        task: 'DEFENSE',
        category: 'MISSING_REPO_CONTEXT',
        count: 2,
        share: 100,
        statuses: { DEFENDED: 2 },
        finalOutcomes: { dropped: 1, stillOpen: 1, other: 0 },
      });
      expect(response.body.buckets).toContainEqual({
        role: 'JUDGE',
        task: 'VERDICT',
        category: 'CONCRETE_FAILURE_PATH',
        count: 1,
        share: 100,
        statuses: { SUSTAINED: 1 },
        finalOutcomes: { dropped: 0, stillOpen: 1, other: 0 },
      });
      expect(response.body.recent[0]).toMatchObject({
        caseId,
        repo,
        task: 'VERDICT',
        engine: 'claude',
        model: 'opus',
      });

      const filtered = await request(app.getHttpServer()).get(
        `/stats/feedback?repo=${repo}&role=ATTORNEY&task=DEFENSE`
      );

      expect(filtered.body.total).toBe(2);
      expect(filtered.body.buckets).toHaveLength(1);
    });
  });

  it('renders a self-contained HTML report with CSP header and escaped content', async () => {
    await withSeededDebate(async () => {
      const response = await request(app.getHttpServer()).get(
        `/stats/feedback/report?repo=${repo}`
      );

      expect(response.status).toBe(200);
      expect(response.headers['content-type']).toContain('text/html');
      expect(response.headers['content-security-policy']).toBe(
        "default-src 'none'; style-src 'unsafe-inline'"
      );
      expect(response.text).toContain('Merge Verdict — Role Feedback Report');
      expect(response.text).toContain('MISSING_REPO_CONTEXT');
      expect(response.text).toContain('dropped 1');
      expect(response.text).toContain('open 1');
    });

    const escaped = renderFeedbackReport({
      filters: { repo: '<script>alert(1)</script>' },
      total: 0,
      cases: 0,
      repos: 0,
      buckets: [],
      recent: [],
    });

    expect(escaped).not.toContain('<script>alert(1)</script>');
    expect(escaped).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });
});
