CREATE TABLE usage_event (
  run_id TEXT PRIMARY KEY,
  installation_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  ci INTEGER NOT NULL,
  framework TEXT NOT NULL,
  command TEXT NOT NULL,
  outcome TEXT NOT NULL,
  mobile_check INTEGER NOT NULL,
  received_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE INDEX usage_event_received ON usage_event (received_at);
CREATE INDEX usage_event_return ON usage_event (project_id, received_at)
  WHERE ci = 0 AND command = 'check' AND outcome = 'completed' AND mobile_check = 1;

CREATE TABLE latest_report (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  as_of INTEGER NOT NULL,
  report TEXT NOT NULL
);
