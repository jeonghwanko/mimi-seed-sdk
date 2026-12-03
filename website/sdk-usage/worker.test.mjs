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
  assert.equal((await worker.fetch(new Request('https://example.test/api/sdk-usage'), env)).status, 405);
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
