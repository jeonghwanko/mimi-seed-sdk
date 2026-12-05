import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import worker from './worker.mjs';

function database(t) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec(readFileSync(new URL('./migrations/0001_usage.sql', import.meta.url), 'utf8'));
  const db = {
    prepare(sql) {
      return { bind: (...values) => {
        const statement = sqlite.prepare(sql);
        const args = /\?\d/.test(sql) ? [Object.fromEntries(values.map((value, i) => [`?${i + 1}`, value]))] : values;
        return {
          run: () => ({ meta: statement.run(...args) }),
          all: () => ({ results: statement.all(...args) }),
        };
      } };
    },
    batch: statements => statements.map(statement => statement.all()),
  };
  return { sqlite, db };
}

const sample = {
  schema: 1, installationId: randomUUID(), runId: randomUUID(), projectId: 'a'.repeat(64),
  version: '1.2.3', os: 'win32', ci: false, framework: 'expo', command: 'check',
  outcome: 'completed', durationMs: 35, platforms: ['android'], codes: [],
};

test('ingestion validates the payload, enforces the limit and deduplicates run IDs', async t => {
  const { sqlite, db } = database(t);
  const env = { USAGE_DB: db, INGEST_LIMIT: { limit: async () => ({ success: true }) } };
  const send = payload => worker.fetch(new Request('https://example.test/api/sdk-usage', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  }), env);
  assert.equal((await send(sample)).status, 204);
  assert.equal((await send(sample)).status, 204);
  assert.equal((await send({ ...sample, text: 'unexpected' })).status, 400);
  assert.equal((await send('x'.repeat(8200))).status, 413);
  env.INGEST_LIMIT.limit = async () => ({ success: false });
  assert.equal((await send(sample)).status, 429);
  assert.equal(sqlite.prepare('SELECT count(*) AS total FROM usage_event').get().total, 1);
  const probe = await worker.fetch(new Request('https://example.test/api/sdk-usage'), env);
  assert.equal(probe.status, 405);
  assert.equal(probe.headers.get('X-Usage-Schemas'), '1, 2');
});

test('daily maintenance aggregates eligible runs and deletes only events older than 90 days', async t => {
  const { sqlite, db } = database(t);
  const now = Date.UTC(2026, 11, 3, 3, 17);
  const day = 86_400_000;
  const insert = sqlite.prepare('INSERT INTO usage_event VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  function add(age, { project = sample.projectId, ci = 0, mobile = 1 } = {}) {
    insert.run(randomUUID(), sample.installationId, project, ci, 'expo', 'check', 'completed', mobile, now - age);
  }
  add(90 * day + 1);
  add(90 * day);
  add(14 * day);
  add(7 * day);
  add(7 * day, { project: 'b'.repeat(64) });
  add(5 * day, { project: 'b'.repeat(64), mobile: 0 });
  add(6 * day, { ci: 1 });
  await worker.scheduled({ scheduledTime: now }, { USAGE_DB: db });

  const report = JSON.parse(sqlite.prepare('SELECT report FROM latest_report').get().report);
  assert.deepEqual(report.windows[0], { days: 7, reportedRuns: 3, completedChecks: 2, installations: 1, projects: 2, setupsCompleted: 0 });
  assert.deepEqual(report.observedSevenDayReturn, { eligibleProjects: 2, returningProjects: 1, rate: 0.5 });
  assert.equal(report.ciRuns, 1);
  assert.equal(report.expiredEventsDeleted, 1);
  assert.equal(sqlite.prepare('SELECT MIN(received_at) AS oldest FROM usage_event').get().oldest, now - 90 * day);
  await worker.scheduled({ scheduledTime: now }, { USAGE_DB: db });
  assert.equal(JSON.parse(sqlite.prepare('SELECT report FROM latest_report').get().report).expiredEventsDeleted, 1);
});

test('minimal activity accepts only categories, never tool input, and deduplicates retries', async t => {
  const { sqlite, db } = database(t);
  const env = { USAGE_DB: db, INGEST_LIMIT: { limit: async () => ({ success: true }) } };
  const send = async event => (await worker.fetch(new Request('https://example.test/api/sdk-usage', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(event),
  }), env)).status;
  const event = { schema: 2, installationId: randomUUID(), runId: randomUUID(), ci: false, command: 'mcp' };
  for (const invalid of [{ args: {} }, { command: 'unknown' }, { command: 'check' }, { ci: 'false' }, { runId: 'bad' }]) {
    assert.equal(await send({ ...event, ...invalid }), 400);
  }
  assert.equal(await send(event), 204);
  assert.equal(await send(event), 204);
  assert.equal(await send({ ...event, command: 'doctor', runId: randomUUID() }), 204);
  const rows = sqlite.prepare('SELECT * FROM usage_event').all();
  assert.equal(rows.length, 2);
  assert.ok(rows.every(r => r.installation_id === event.installationId && !r.project_id && !r.mobile_check));
});

test('activity deduplicates channels, omits CI, failed and partial days, and matures cohorts', async t => {
  const { sqlite, db } = database(t);
  const today = Date.UTC(2026, 11, 3);
  const day = 86400000;
  const insert = sqlite.prepare('INSERT INTO usage_event VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  function add(id, age, command, ci = 0, outcome = 'completed', mobile = 1) {
    insert.run(randomUUID(), id, '', ci, 'unreported', command, outcome, mobile, today - age * day + 1000);
  }
  add('a', 8, 'check');
  add('a', 1, 'mcp'); // day 7 across channels
  add('a', 1, 'social-mcp');
  add('b', 8, 'mcp');
  add('b', 8, 'mcp'); // same day only
  add('b', 3, 'doctor', 1);
  add('b', 2, 'check', 0, 'failed');
  add('b', 1, 'check', 0, 'completed', 0);
  add('c', 7, 'mcp'); // day 7 is still in progress
  add('c', 1, 'doctor');
  add('d', 31, 'setup');
  add('d', 1, 'doctor'); // day 30
  add('e', 0, 'mcp');
  add('f', 60, 'init');
  add('f', 9, 'doctor'); // outside the first-seen cohort
  await worker.scheduled({ scheduledTime: today + 3600000 }, { USAGE_DB: db });
  const { activity, ciRuns, windows } = JSON.parse(sqlite.prepare('SELECT report FROM latest_report').get().report);
  const row = (table, days, channel = 'combined') => activity[table].find(x => x.days === days && x.channel === channel);
  assert.equal(ciRuns, 1);
  assert.equal(windows[0].reportedRuns, 2); // only the two legacy check attempts, never MCP pings
  assert.equal(row('active', 1).activeInstallations, 3);
  assert.equal(row('active', 7).activeInstallations, 3);
  assert.equal(row('active', 7).repeatInstallations, 1);
  assert.equal(row('active', 7, 'mcp').activeInstallations, 2);
  assert.equal(row('active', 7, 'cli').activeInstallations, 2);
  assert.equal(row('active', 30).activeInstallations, 5);
  assert.equal(row('returnWithin', 7).eligibleInstallations, 3);
  assert.equal(row('returnWithin', 7).returningInstallations, 1);
  assert.equal(row('returnWithin', 7).rate, 1 / 3);
  assert.equal(row('returnWithin', 7, 'mcp').rate, 0);
  assert.equal(row('returnWithin', 30).rate, 1);
  assert.equal(row('returnWithin', 30, 'mcp').rate, null);
  const summary = sqlite.prepare(readFileSync(new URL('./activity.sql', import.meta.url), 'utf8')).all();
  assert.equal(summary.length, 9);
  assert.equal(summary[1].channel, 'combined');
  assert.equal(summary[1].return_pct, 33.3);
  assert.equal(summary[8].return_pct, null);
});
