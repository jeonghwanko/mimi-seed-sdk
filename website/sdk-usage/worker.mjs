const PATH = '/api/sdk-usage';
const DAY = 86_400_000;
const MAX_BODY_BYTES = 8192;
const WINDOWS = [7, 14, 28];
const FRAMEWORKS = ['expo', 'unity', 'react-native', 'native-or-unknown'];
const SYSTEMS = ['aix', 'android', 'darwin', 'freebsd', 'linux', 'openbsd', 'sunos', 'win32'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const FIELDS = ['schema', 'installationId', 'projectId', 'runId', 'version', 'os', 'ci',
  'framework', 'command', 'outcome', 'durationMs', 'platforms', 'codes'];

const ACTIVITIES = ['init', 'doctor', 'notes', 'review', 'deploy', 'remote-check', 'mcp', 'social-mcp'];
const ACTIVITY_FIELDS = ['schema', 'installationId', 'runId', 'ci', 'command'];

function validEvent(event) {
  if (event?.schema === 2) {
    return Object.keys(event).length === ACTIVITY_FIELDS.length && ACTIVITY_FIELDS.every(key => Object.hasOwn(event, key))
      && typeof event.installationId === 'string' && UUID.test(event.installationId)
      && typeof event.runId === 'string' && UUID.test(event.runId)
      && typeof event.ci === 'boolean' && ACTIVITIES.includes(event.command);
  }
  return event && typeof event === 'object' && !Array.isArray(event)
    && Object.keys(event).length === FIELDS.length && FIELDS.every(key => Object.hasOwn(event, key))
    && event.schema === 1
    && typeof event.installationId === 'string' && UUID.test(event.installationId)
    && typeof event.runId === 'string' && UUID.test(event.runId)
    && typeof event.projectId === 'string' && /^[a-f0-9]{64}$/.test(event.projectId)
    && typeof event.version === 'string' && event.version.length <= 40
    && /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(event.version)
    && SYSTEMS.includes(event.os) && typeof event.ci === 'boolean' && FRAMEWORKS.includes(event.framework)
    && ['check', 'setup'].includes(event.command) && ['completed', 'failed', 'incomplete'].includes(event.outcome)
    && Number.isInteger(event.durationMs) && event.durationMs >= 0 && event.durationMs <= DAY
    && Array.isArray(event.platforms) && event.platforms.length <= 2
    && event.platforms.every(platform => ['android', 'ios'].includes(platform))
    && Array.isArray(event.codes) && event.codes.length <= 60
    && event.codes.every(code => typeof code === 'string' && /^[a-zA-Z0-9_]{1,80}$/.test(code));
}

async function readEvent(request) {
  if (!request.body) return { status: 400 };
  if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) return { status: 413 };
  const reader = request.body.getReader();
  const bytes = new Uint8Array(MAX_BODY_BYTES);
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.byteLength > MAX_BODY_BYTES) {
        void reader.cancel().catch(() => {});
        return { status: 413 };
      }
      bytes.set(value, length);
      length += value.byteLength;
    }
    const event = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)));
    return validEvent(event) ? { event } : { status: 400 };
  } catch {
    return { status: 400 };
  }
}

async function receiveUsage(request, env) {
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const { success } = await env.INGEST_LIMIT.limit({ key: ip });
  if (!success) return new Response(null, { status: 429, headers: { 'Retry-After': '60' } });
  const { event, status } = await readEvent(request);
  if (!event) return new Response(null, { status });
  await env.USAGE_DB.prepare(`
    INSERT INTO usage_event
      (run_id, installation_id, project_id, ci, framework, command, outcome, mobile_check, received_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (run_id) DO NOTHING
  `).bind(event.runId.toLowerCase(), event.installationId.toLowerCase(), event.projectId ?? '', Number(event.ci),
    event.framework ?? 'unreported', event.command, event.outcome ?? 'completed',
    Number(event.command === 'check' && !event.codes.includes('NO_MOBILE_PROJECT')), Date.now()).run();
  return new Response(null, { status: 204 });
}

// Deduplicate both servers as MCP and count a shared installation once across CLI and MCP.
// The daily snapshot ends at UTC midnight. Even a short session straddling midnight can return.
const ACTIVE_DAYS = `
  WITH activity AS (
    SELECT DISTINCT installation_id, CAST(received_at / 86400000 AS INTEGER) AS day,
      CASE WHEN command IN ('mcp', 'social-mcp') THEN 'mcp' ELSE 'cli' END AS channel
    FROM usage_event
    WHERE ci = 0 AND outcome = 'completed' AND received_at < ?1
      AND (command != 'check' OR mobile_check = 1)
  ), days AS (
    SELECT * FROM activity
    UNION SELECT installation_id, day, 'combined' FROM activity
  ), channels(channel) AS (VALUES ('combined'), ('cli'), ('mcp'))`;

async function maintainUsage(db, now) {
  const expired = await db.prepare('DELETE FROM usage_event WHERE received_at < ?').bind(now - 90 * DAY).run();
  const today = Math.floor(now / DAY);
  const [windows, frameworks, retention, active, returns] = await db.batch([
    db.prepare(`
      WITH windows(days, start) AS (VALUES (7, ?1), (14, ?2), (28, ?3)),
      recent AS (
        SELECT *, command = 'check' AND outcome = 'completed' AND mobile_check = 1 AS activation
        FROM usage_event WHERE ci = 0 AND command IN ('check', 'setup') AND received_at BETWEEN ?3 AND ?4
      )
      SELECT days, COUNT(run_id) AS reportedRuns, COUNT(*) FILTER (WHERE activation) AS completedChecks,
        COUNT(DISTINCT installation_id) FILTER (WHERE activation) AS installations,
        COUNT(DISTINCT project_id) FILTER (WHERE activation) AS projects,
        COUNT(*) FILTER (WHERE command = 'setup' AND outcome = 'completed') AS setupsCompleted
      FROM windows LEFT JOIN recent ON recent.received_at >= windows.start GROUP BY days ORDER BY days
    `).bind(...WINDOWS.map(days => now - days * DAY), now),
    db.prepare(`SELECT ci, framework, COUNT(*) AS runs FROM usage_event
      WHERE received_at BETWEEN ? AND ? GROUP BY ci, framework`).bind(now - 28 * DAY, now),
    db.prepare(`
      WITH first_checks AS (
        SELECT project_id, MIN(received_at) AS first_check FROM usage_event
        WHERE ci = 0 AND command = 'check' AND outcome = 'completed' AND mobile_check = 1
          AND received_at BETWEEN ?1 AND ?2
        GROUP BY project_id
        HAVING MIN(received_at) <= ?3
      )
      SELECT COUNT(*) AS eligibleProjects, COUNT(*) FILTER (WHERE EXISTS (
        SELECT 1 FROM usage_event AS later
        WHERE later.project_id = first_checks.project_id AND ci = 0 AND command = 'check'
          AND outcome = 'completed' AND mobile_check = 1
          AND later.received_at BETWEEN first_checks.first_check + ?4 AND first_checks.first_check + ?5
      )) AS returningProjects FROM first_checks
    `).bind(now - 28 * DAY, now, now - 7 * DAY, DAY, 7 * DAY),
    db.prepare(`${ACTIVE_DAYS},
      periods(span) AS (VALUES (1), (7), (30)),
      frequency AS (
        SELECT channel, span, installation_id, COUNT(*) AS activeDays
        FROM days JOIN periods ON day >= ?2 - span
        GROUP BY channel, span, installation_id
      )
      SELECT channel, span AS days, COUNT(installation_id) AS activeInstallations,
        COUNT(*) FILTER (WHERE activeDays > 1) AS repeatInstallations
      FROM channels CROSS JOIN periods LEFT JOIN frequency USING(channel, span)
      GROUP BY channel, span ORDER BY channel, span
    `).bind(today * DAY, today),
    db.prepare(`${ACTIVE_DAYS},
      periods(span) AS (VALUES (7), (30)),
      first_seen AS (
        SELECT channel, installation_id, MIN(day) AS firstDay FROM days GROUP BY channel, installation_id
      ), cohort AS (
        SELECT channel, span, installation_id, MAX(day > firstDay) AS returned
        FROM first_seen JOIN days USING(channel, installation_id)
        JOIN periods ON firstDay BETWEEN ?2 - span - 28 AND ?2 - span - 1
        WHERE day <= firstDay + span
        GROUP BY channel, span, installation_id
      )
      SELECT channel, span AS days, COUNT(installation_id) AS eligibleInstallations,
        COALESCE(SUM(returned), 0) AS returningInstallations
      FROM channels CROSS JOIN periods LEFT JOIN cohort USING(channel, span)
      GROUP BY channel, span ORDER BY channel, span
    `).bind(today * DAY, today),
  ]);
  const frameworkRuns = Object.fromEntries(FRAMEWORKS.map(framework => [framework, 0]));
  let ciRuns = 0;
  for (const row of frameworks.results) {
    if (row.ci) ciRuns += row.runs;
    else if (FRAMEWORKS.includes(row.framework)) frameworkRuns[row.framework] = row.runs;
  }
  const { eligibleProjects, returningProjects } = retention.results[0];
  const report = {
    asOf: new Date(now).toISOString(), windows: windows.results, ciRuns, frameworkRuns,
    activity: {
      endExclusive: new Date(today * DAY).toISOString(),
      active: active.results,
      returnWithin: returns.results.map(row => ({
        ...row, rate: row.eligibleInstallations ? row.returningInstallations / row.eligibleInstallations : null,
        cohortStart: new Date((today - row.days - 28) * DAY).toISOString().slice(0, 10),
        cohortEnd: new Date((today - row.days - 1) * DAY).toISOString().slice(0, 10),
      })),
    },
    observedSevenDayReturn: { eligibleProjects, returningProjects, rate: eligibleProjects ? returningProjects / eligibleProjects : null },
    expiredEventsDeleted: expired.meta.changes,
  };
  await db.prepare(`INSERT INTO latest_report (id, as_of, report) VALUES (1, ?, ?)
    ON CONFLICT (id) DO UPDATE SET as_of = excluded.as_of, report = excluded.report
    WHERE excluded.as_of > latest_report.as_of`).bind(now, JSON.stringify(report)).run();
}

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname !== PATH) return new Response(null, { status: 404 });
    if (request.method !== 'POST') return new Response(null, {
      status: 405, headers: { Allow: 'POST', 'X-Usage-Schemas': '1, 2', 'Cache-Control': 'no-store' },
    });
    if (request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
      return new Response(null, { status: 415 });
    }
    try {
      return await receiveUsage(request, env);
    } catch {
      return new Response(null, { status: 503 });
    }
  },
  async scheduled(controller, env) {
    await maintainUsage(env.USAGE_DB, controller.scheduledTime);
  },
};
