-- One database per game and environment.
CREATE TABLE IF NOT EXISTS players (
  uid TEXT PRIMARY KEY NOT NULL,
  customer TEXT UNIQUE NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0,
  snapshot TEXT NOT NULL DEFAULT 'null'
);
CREATE TABLE IF NOT EXISTS ledger (
  id TEXT PRIMARY KEY NOT NULL,
  uid TEXT NOT NULL REFERENCES players(uid),
  product TEXT NOT NULL,
  diamonds INTEGER NOT NULL,
  energy INTEGER NOT NULL,
  created INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS ledger_player ON ledger(uid);

-- Phase 2. The original ledger is immutable after cutover.
CREATE TABLE IF NOT EXISTS economy_events (
  id TEXT PRIMARY KEY NOT NULL,
  uid TEXT NOT NULL REFERENCES players(uid),
  version INTEGER NOT NULL,
  product TEXT NOT NULL,
  state TEXT NOT NULL,
  created INTEGER NOT NULL,
  UNIQUE(uid, version)
);

CREATE TABLE IF NOT EXISTS reward_mail (
  id TEXT PRIMARY KEY NOT NULL,
  uid TEXT NOT NULL REFERENCES players(uid),
  title TEXT NOT NULL,
  rewards TEXT NOT NULL,
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS reward_inbox ON reward_mail(uid, expires);
