import { FEEDBACK_TASKS, type FeedbackTask } from '#src/adapters/dto/feedback-categories.js';

import type { FeedbackBucket, FeedbackStatsResponse } from './stats.service.js';

const taskMeta: Record<FeedbackTask, { title: string; subtitle: string; color: string }> = {
  DEFENSE: {
    title: 'Attorney — Defense',
    subtitle: 'Why claims were defended, mitigated, or conceded',
    color: '#0ea5e9',
  },
  CLAIMS: {
    title: 'Prosecutor — Claims',
    subtitle: 'Types of defects raised on turn 1',
    color: '#f43f5e',
  },
  EVALUATION: {
    title: 'Prosecutor — Evaluation',
    subtitle: 'Why defenses were dismissed or upheld',
    color: '#f43f5e',
  },
  VERDICT: {
    title: 'Judge — Verdict',
    subtitle: 'Why deadlocked claims were sustained or overruled',
    color: '#f59e0b',
  },
};

const htmlEscapes: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

const escapeHtml = (value: string | number): string =>
  String(value).replace(/[&<>"']/g, (char) => htmlEscapes[char]);

const renderStatuses = (statuses: Record<string, number>): string =>
  Object.entries(statuses)
    .sort((first, second) => second[1] - first[1])
    .map(([status, count]) => `${escapeHtml(status)}: ${count}`)
    .join(', ');

const renderTaskSection = (task: FeedbackTask, buckets: FeedbackBucket[]): string => {
  const { title, subtitle, color } = taskMeta[task];
  const taskBuckets = buckets.filter((bucket) => bucket.task === task);

  if (taskBuckets.length === 0) {
    return '';
  }

  const maxCount = Math.max(...taskBuckets.map((bucket) => bucket.count), 1);
  const rows = taskBuckets
    .map((bucket) => {
      const width = Math.max(2, Math.round((bucket.count / maxCount) * 100));
      const { dropped, stillOpen, other } = bucket.finalOutcomes;

      return `<tr>
        <td class="cat">${escapeHtml(bucket.category)}</td>
        <td class="bar-cell">
          <div class="bar-track"><div class="bar-fill" style="width:${width}%;background:${color}"></div></div>
        </td>
        <td class="num">${bucket.count} <span class="muted">(${bucket.share}%)</span></td>
        <td class="muted">${renderStatuses(bucket.statuses)}</td>
        <td class="outcomes">
          <span class="pill dropped" title="DISMISSED or OVERRULED">dropped ${dropped}</span>
          <span class="pill open" title="CONCEDED or SUSTAINED">open ${stillOpen}</span>
          ${other > 0 ? `<span class="pill other">other ${other}</span>` : ''}
        </td>
      </tr>`;
    })
    .join('\n');

  return `<section class="card">
    <h2>${escapeHtml(title)}</h2>
    <p class="subtitle">${escapeHtml(subtitle)}</p>
    <table>
      <thead>
        <tr>
          <th>Category</th>
          <th>Distribution</th>
          <th class="num">Count</th>
          <th>Turn statuses</th>
          <th>Final claim outcome</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  </section>`;
};

const renderOption = (value: string, label: string, selected?: string): string =>
  `<option value="${escapeHtml(value)}"${selected === value ? ' selected' : ''}>${escapeHtml(label)}</option>`;

export function renderFeedbackReport(stats: FeedbackStatsResponse): string {
  const topDefense = stats.buckets.find((bucket) => bucket.task === 'DEFENSE');
  const taskSections = FEEDBACK_TASKS.filter((task) =>
    stats.buckets.some((bucket) => bucket.task === task)
  )
    .map((task) => renderTaskSection(task, stats.buckets))
    .join('\n');

  const recentRows = stats.recent
    .map(
      (item) => `<tr>
        <td><a href="/cases/${item.caseId}">#${item.caseId}</a> · ${escapeHtml(item.claimCode)}</td>
        <td>${escapeHtml(item.repo)}#${item.prNumber}</td>
        <td>${escapeHtml(item.task)}</td>
        <td class="cat">${escapeHtml(item.category)}</td>
        <td>${escapeHtml(item.status)}</td>
        <td>${escapeHtml(item.finalStatus)}</td>
        <td class="muted">${escapeHtml(item.engine)}/${escapeHtml(item.model)}</td>
        <td class="muted">${escapeHtml(item.createdAt.slice(0, 19).replace('T', ' '))}Z</td>
      </tr>`
    )
    .join('\n');

  const emptyState =
    stats.total === 0
      ? '<section class="card"><p class="muted">No categorized feedback recorded yet for these filters.</p></section>'
      : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Merge Verdict — Role Feedback Report</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; background: #0d1117; color: #e6edf3; line-height: 1.45; }
  main { max-width: 1120px; margin: 0 auto; padding: 24px 16px 48px; }
  header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 12px; margin-bottom: 18px; }
  h1 { margin: 0; font-size: 1.4rem; }
  h2 { margin: 0 0 4px; font-size: 1.05rem; }
  .subtitle, .muted { color: #8b949e; font-size: 0.85rem; }
  .subtitle { margin: 0 0 12px; }
  a { color: #58a6ff; text-decoration: none; }
  a:hover { text-decoration: underline; }
  .card { background: #161b22; border: 1px solid #30363d; border-radius: 10px; padding: 16px; margin-bottom: 16px; overflow-x: auto; }
  form.filters { display: flex; flex-wrap: wrap; gap: 10px; align-items: end; }
  label { display: flex; flex-direction: column; gap: 4px; font-size: 0.8rem; color: #8b949e; }
  input, select, button { background: #0d1117; color: #e6edf3; border: 1px solid #30363d; border-radius: 6px; padding: 6px 10px; font-size: 0.9rem; }
  button { background: #238636; border-color: #2ea043; font-weight: 600; cursor: pointer; }
  .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; margin-bottom: 16px; }
  .kpi { background: #161b22; border: 1px solid #30363d; border-radius: 10px; padding: 14px 16px; }
  .kpi .label { font-size: 0.78rem; color: #8b949e; text-transform: uppercase; letter-spacing: 0.04em; }
  .kpi .value { font-size: 1.35rem; font-weight: 700; margin-top: 4px; word-break: break-word; }
  table { width: 100%; border-collapse: collapse; font-size: 0.88rem; }
  th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid #21262d; vertical-align: middle; }
  th { color: #8b949e; font-weight: 600; font-size: 0.78rem; text-transform: uppercase; }
  tr:last-child td { border-bottom: none; }
  td.cat { font-family: ui-monospace, SFMono-Regular, monospace; font-size: 0.82rem; white-space: nowrap; }
  td.num, th.num { text-align: right; white-space: nowrap; }
  td.bar-cell { width: 220px; min-width: 120px; }
  .bar-track { height: 10px; background: #21262d; border-radius: 999px; overflow: hidden; }
  .bar-fill { height: 100%; border-radius: 999px; }
  .outcomes { white-space: nowrap; }
  .pill { display: inline-block; padding: 2px 7px; border-radius: 999px; font-size: 0.75rem; margin-right: 4px; }
  .pill.dropped { background: rgba(14, 165, 233, 0.16); color: #7dd3fc; }
  .pill.open { background: rgba(244, 63, 94, 0.16); color: #fda4af; }
  .pill.other { background: rgba(139, 148, 158, 0.16); color: #c9d1d9; }
</style>
</head>
<body>
<main>
  <header>
    <div>
      <h1>Merge Verdict — Role Feedback Report</h1>
      <span class="muted">Internal localhost-only stats · <a href="/stats/feedback">JSON API</a></span>
    </div>
  </header>

  <section class="card">
    <form class="filters" method="get" action="/stats/feedback/report">
      <label>Repo
        <input type="text" name="repo" placeholder="owner/name" value="${escapeHtml(stats.filters.repo ?? '')}">
      </label>
      <label>Role
        <select name="role">
          ${renderOption('', 'All roles', stats.filters.role)}
          ${renderOption('PROSECUTOR', 'Prosecutor', stats.filters.role)}
          ${renderOption('ATTORNEY', 'Attorney', stats.filters.role)}
          ${renderOption('JUDGE', 'Judge', stats.filters.role)}
        </select>
      </label>
      <label>Task
        <select name="task">
          ${renderOption('', 'All tasks', stats.filters.task)}
          ${renderOption('DEFENSE', 'Defense', stats.filters.task)}
          ${renderOption('CLAIMS', 'Claims', stats.filters.task)}
          ${renderOption('EVALUATION', 'Evaluation', stats.filters.task)}
          ${renderOption('VERDICT', 'Verdict', stats.filters.task)}
        </select>
      </label>
      <label>Since (RFC 3339)
        <input type="text" name="since" placeholder="2026-12-01T00:00:00Z" value="${escapeHtml(stats.filters.since ?? '')}">
      </label>
      <button type="submit">Apply</button>
      <a href="/stats/feedback/report">Reset</a>
    </form>
  </section>

  <section class="kpis">
    <div class="kpi"><div class="label">Total Decisions</div><div class="value">${stats.total}</div></div>
    <div class="kpi"><div class="label">Cases Covered</div><div class="value">${stats.cases}</div></div>
    <div class="kpi"><div class="label">Repositories</div><div class="value">${stats.repos}</div></div>
    <div class="kpi"><div class="label">Top Defense Reason</div><div class="value">${topDefense ? `${escapeHtml(topDefense.category)} <span class="muted">(${topDefense.share}%)</span>` : '—'}</div></div>
  </section>

  ${emptyState}
  ${taskSections}

  ${
    stats.recent.length > 0
      ? `<section class="card">
    <h2>Recent decisions</h2>
    <p class="subtitle">Latest ${stats.recent.length} categorized entries</p>
    <table>
      <thead>
        <tr>
          <th>Case · Claim</th>
          <th>PR</th>
          <th>Task</th>
          <th>Category</th>
          <th>Status</th>
          <th>Final</th>
          <th>Engine/Model</th>
          <th>Recorded</th>
        </tr>
      </thead>
      <tbody>${recentRows}</tbody>
    </table>
  </section>`
      : ''
  }
</main>
</body>
</html>`;
}
